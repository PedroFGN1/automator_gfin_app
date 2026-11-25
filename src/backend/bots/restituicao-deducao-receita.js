const puppeteer = require('puppeteer');
const path = require('path');
const fileUtils = require('../utils/file-utils');
const pptUtils = require('../utils/puppeteer-utils');
const navUtils = require('../utils/navigation-utils');
const logger = require('../utils/logger');
const { iniciarNavegadorComDiagnostico } = require('../utils/browser-launcher');
const { dialog } = require('electron');

// Função Principal exportada para o Electron
async function executarRestituicaoDeducaoReceita(configPerfil, caminhoExcel, diretorioSaida, enviarLog, controle) {
    // enviarLog: função callback para mandar mensagens para a tela (frontend)

    // Helper para logar na tela E no arquivo txt ao mesmo tempo
    const logTotal = (msg) => {
        enviarLog(msg);
        logger.gravarLogSistema(`[BOT-${configPerfil.nome}] ${msg}`);
    };

    logTotal(`🚀 Inicializando Bot: ${configPerfil.nome}...`);
    let browser = null;
    const resultados = []; // Armazena status de cada linha para o relatório final

    try {
        // 1. Preparar Pastas
        logTotal('📂 Preparando diretórios de evidências...');
        const diretorios = fileUtils.prepararDiretorios(diretorioSaida, configPerfil.nome);
        logTotal(`   ↳ Salvo em: ${diretorios.base}`);

        // 2. Ler Excel (Usando exceljs)
        logTotal(`📊 Lendo planilha: ${caminhoExcel}`);
        const dados = await fileUtils.lerExcelInput(caminhoExcel);
        logTotal(`   ✅ ${dados.length} linhas encontradas.`);

        // 3. Abrir Navegador
        logTotal('🌍 Abrindo navegador...');
        browser = await iniciarNavegadorComDiagnostico(
            puppeteer,
            {
                headless: false,
                defaultViewport: null,
                args: ['--start-maximized']
            },
            { nomeBot: configPerfil.nome, logTotal }
        );
        const page = await browser.newPage();

        // 4. Login Manual (Handshake)
        logTotal('🔐 Acessando o portal para Login...');
        await page.goto(configPerfil.url_portal, { waitUntil: 'domcontentloaded' });
        
        logTotal('⚠️  AÇÃO NECESSÁRIA: Faça o Login manualmente no navegador.');
        logTotal('👉 O robô aguarda você estar na tela do SIOFI. ⚠️  Aguardando confirmação do usuário...');

        const respostaUsuario = await dialog.showMessageBox({
            type: 'info',
            title: 'Aguardando Login',
            message: 'Ação Necessária:',
            detail: '1. Faça o login no portal.\n2. Navegue até chegar na tela inicial correta.\n3. Clique em "Iniciar Processamento" abaixo para soltar o robô.',
            buttons: ['Iniciar Processamento', 'Cancelar'],
            defaultId: 0,
            cancelId: 1
        });
        
        // Se o usuário clicar em Cancelar
        if (respostaUsuario.response === 1) {
            throw new Error('Operação cancelada pelo usuário durante o login.');
        }

        logTotal('✅ Confirmação recebida! Iniciando automação...');

        // 5. Loop Stateless
        for (let i = 0; i < dados.length; i++) {
            // --- VERIFICAÇÃO DE PARADA ---
            if (controle && controle.abortar) {
                logTotal('⏹️  Processo interrompido pelo usuário.');
                break; // Sai do loop for
            }

            const linha = dados[i];
            const numLinha = i + 1;
            const idProcesso = linha[configPerfil.mapeamento_colunas.PROCESSO] || `Linha_${numLinha}`;
            
            logTotal(`▶️  Processando ${numLinha}/${dados.length} - Processo: ${idProcesso}`);

            try {
                // A. Navegação Direta
                await page.goto(configPerfil.url_formulario_direto, { waitUntil: 'domcontentloaded' });
                
                // B. Fase 0: Pré-seleção (Finalidade)
                let contexto = await pptUtils.aguardarContextoDoCampo(page, 'txtFinalidade');
                await pptUtils.selecionarOpcaoPorTexto(
                    contexto, 
                    'txtFinalidade', 
                    configPerfil.configuracoes_fixas.texto_selecao_inicial || 'Dedução de Receita com Restituição de Recursos'
                );
                await navUtils.delay(500); // Espera carregamento

                const btnContinuar = await contexto.$('input[value="Continuar"], input[value="Avancar"]');
                if (btnContinuar) {
                    await Promise.all([
                        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
                        btnContinuar.click()
                    ]);
                }

                // C. Fase 1: Formulário Principal
                // Recaptura contexto esperando o campo Órgão
                contexto = await pptUtils.aguardarContextoDoCampo(page, 'txtOrgao');
                
                // Preenchimento do Órgão
                const orgaoCodigo = configPerfil.configuracoes_fixas.orgao_codigo || '9995';
                await pptUtils.preencherTexto(contexto, 'txtOrgao', orgaoCodigo);
                
                // Tratamento de TAB/Reload do Órgão
                await Promise.all([
                    page.waitForNavigation({ timeout: 5000 }).catch(() => null),
                    contexto.keyboard.press('Tab')
                ]);
                await navUtils.delay(2000); // Espera pós-tab

                contexto = await pptUtils.aguardarContextoDoCampo(page, 'txtOrgao'); // Recaptura

                // Data da Restituição (da planilha ou hoje como fallback)
                let dataRestituicao = linha[configPerfil.mapeamento_colunas.DATA];
                let dataObj = null;
                if (dataRestituicao) {
                    dataObj = navUtils.tratarData(dataRestituicao);
                }
                if (!dataObj) {
                    dataObj = navUtils.obterDataHoje();
                }

                if (dataObj) {
                    await pptUtils.preencherTexto(contexto, 'txtDiaCredito', String(dataObj.getUTCDate()).padStart(2, '0'));
                    await pptUtils.preencherTexto(contexto, 'txtMesCredito', String(dataObj.getUTCMonth() + 1).padStart(2, '0'));
                    await pptUtils.preencherTexto(contexto, 'txtAnoCredito', String(dataObj.getUTCFullYear()));
                }

                // Valor
                const valorFormatado = navUtils.formatarMoeda(linha[configPerfil.mapeamento_colunas.VALOR]);
                await pptUtils.preencherTexto(contexto, 'txtValor', valorFormatado);

                // Beneficiário (Lógica de Injeção e Busca)
                const cpfCnpj = linha[configPerfil.mapeamento_colunas.CPF_CNPJ];
                const nomeBenef = linha[configPerfil.mapeamento_colunas.NOME];
                
                // Busca ID (Aba oculta)
                const idBenef = await pptUtils.buscarIdBeneficiario(browser, configPerfil.url_base_sistema, cpfCnpj);
                if (!idBenef) {
                    throw new Error(`Beneficiário com CPF/CNPJ ${cpfCnpj} não encontrado no sistema.`);
                }

                // Injeta Beneficiário
                await contexto.evaluate((nome, doc, id) => {
                    const iNome = document.querySelector('input[name="nomePessoa"]');
                    if (iNome) { 
                        iNome.removeAttribute('readonly'); 
                        iNome.removeAttribute('onchange'); 
                        iNome.value = nome;
                    }
                    
                    const iDoc = document.querySelector('input[name="cpfCNPJ"]');
                    if (iDoc) iDoc.value = String(doc).replace(/\D/g, '');

                    const iId = document.querySelector('input[name="idPessoa"]');
                    if (iId) iId.value = id || '';

                    if (iDoc) iDoc.dispatchEvent(new Event('change', { bubbles: true }));
                }, nomeBenef, cpfCnpj, idBenef);

                await navUtils.delay(300); // Espera pós-injeção

                // ------- Débito (Receita Dinâmica ou Fixa)
                const receitaDebito = linha[configPerfil.mapeamento_colunas.RECEITA_DEBITO] || 
                                      configPerfil.configuracoes_fixas.receita_debito || 
                                      configPerfil.configuracoes_fixas.receita_debito_padrao;

                if (!receitaDebito) {
                    throw new Error('Código de Receita Débito não informado na planilha nem no perfil.');
                }

                await pptUtils.preencherTexto(contexto, 'txtCodigoReceitaDebito', String(receitaDebito).trim());
                
                contexto = await pptUtils.aguardarContextoDoCampo(page, 'txtTipoContaDebito');

                await Promise.all([
                    page.waitForNavigation({ timeout: 5000 }).catch(() => null),
                    contexto.keyboard.press('Tab')
                ]);
                await navUtils.delay(1000); // Espera pós-tab

                contexto = await pptUtils.aguardarContextoDoCampo(page, 'txtTipoContaDebito');

                // Tipo Conta Débito
                await pptUtils.selecionarOpcaoPorTexto(
                    contexto, 
                    'txtTipoContaDebito', 
                    configPerfil.configuracoes_fixas.tipo_debito_texto || 'CUTE'
                );
                await navUtils.delay(500);

                // Conta Débito (Injeção)
                const debito_names = {
                    banco: 'txtBancoDebito',
                    agencia: 'txtAgenciaDebito',
                    conta: 'txtContaDebito'
                };
                const valoresDebito = configPerfil.configuracoes_fixas.conta_debito;
                if (valoresDebito) {
                    await pptUtils.injetarValor(contexto, debito_names, valoresDebito);
                    await navUtils.delay(300);
                }

                // DDR Débito (se aplicável ao perfil)
                if (configPerfil.configuracoes_fixas.ddr_debito_texto) {
                    const cboDdr = await contexto.$('select[name="cboDDRDebito"]');
                    if (cboDdr) {
                        await pptUtils.selecionarOpcaoPorTexto(contexto, 'cboDDRDebito', configPerfil.configuracoes_fixas.ddr_debito_texto);
                        await navUtils.delay(500);
                    }
                }

                // ------- Crédito
                const bancoCredito = linha[configPerfil.mapeamento_colunas.BANCO_CREDITO];
                const agenciaCredito = linha[configPerfil.mapeamento_colunas.AGENCIA_CREDITO];
                const contaCredito = linha[configPerfil.mapeamento_colunas.CONTA_CREDITO];
                const possuiDadosCredito = [bancoCredito, agenciaCredito, contaCredito].some(valor =>
                    valor !== null && valor !== undefined && String(valor).trim() !== ''
                );

                if (possuiDadosCredito) {
                    await pptUtils.selecionarOpcaoPorTexto(
                        contexto, 
                        'txtTipoContaCredito', 
                        configPerfil.configuracoes_fixas.tipo_credito_texto || 'Movimento'
                    );
                    await navUtils.delay(300);

                    await pptUtils.preencherTexto(contexto, 'txtBancoCredito', bancoCredito);
                    await pptUtils.preencherTexto(contexto, 'txtAgenciaCredito', agenciaCredito);
                    await pptUtils.preencherTexto(contexto, 'txtContaCredito', contaCredito);
                }

                // ------- Lista de Credores (SEMPRE DESMARCADO)
                await contexto.evaluate(() => {
                    const chkCredores = document.querySelector('input[name="txtListaCredores"]');
                    if (chkCredores) {
                        chkCredores.checked = false;
                        chkCredores.value = 'N';
                    }
                });
                await navUtils.delay(200);

                // ------- Histórico
                const textoHistorico = linha[configPerfil.mapeamento_colunas.HISTORICO] || '';
                await pptUtils.preencherTexto(contexto, 'txtHistorico', textoHistorico);
                await navUtils.delay(300);

                // ------- Opções Finais (Enviar para Banco & Rascunho)
                const enviarBanco = configPerfil.configuracoes_fixas.enviar_para_banco || 'S';
                await pptUtils.marcarOpcao(contexto, 'txtEnviarBanco', enviarBanco);
                await navUtils.delay(300);

                const isRascunho = configPerfil.configuracoes_fixas.rascunho || 'N';
                await pptUtils.marcarOpcao(contexto, 'txtIsRascunho', isRascunho);
                await navUtils.delay(300);

                // ------- D. Submissão (Incluir)
                let mensagemErroAlert = null;

                // Prepara ouvinte de Alert/Dialog
                const listenerDialog = async d => {
                    mensagemErroAlert = d.message();
                    console.log(`      ⚠️ ALERTA DETECTADO: "${mensagemErroAlert}"`);
                    await d.accept();
                };
                page.on('dialog', listenerDialog);

                // Clica em "Incluir"
                const botaoIncluir = await contexto.$('input[value="Incluir"]');
                if (botaoIncluir) {
                    await botaoIncluir.click();
                    try {
                        await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 5000 });
                    } catch (e) {
                        // Se der timeout, alert pode ter aparecido
                    }
                }

                // Remove ouvinte de dialog
                page.off('dialog', listenerDialog);

                // Verificação de erro da inclusão
                if (mensagemErroAlert) {
                    console.error(`      ❌ FALHA: O site recusou a inclusão. Motivo: ${mensagemErroAlert}`);
                    throw new Error(`Inclusão recusada: ${mensagemErroAlert}`);
                }

                // E. Tela de Confirmação
                contexto = page.frames().find(f => f.name() === 'principal') || page;
                const botaoConfirmarSim = await contexto.$('input[value="Sim"], input[value="Confirmar"]');

                if (botaoConfirmarSim) {
                    console.log('   ✅ Validação preliminar aceita. Confirmando operação...');
                    
                    // Screenshot de conferência
                    await page.screenshot({ 
                        path: path.join(diretorios.evidencias, `${idProcesso}_CONFERÊNCIA.png`), 
                        fullPage: true 
                    });

                    // Confirmação final
                    await Promise.all([
                        page.waitForNavigation({ timeout: 10000 }),
                        botaoConfirmarSim.click()
                    ]);
                } else {
                    console.warn('      ⚠️ Situação incerta: Não apareceu botão de confirmação nem alerta.');
                    await page.screenshot({ 
                        path: path.join(diretorios.evidencias, `${idProcesso}_ERRO_INCERTO.png`), 
                        fullPage: true 
                    });
                }

                // Captura do Número da OP
                let textoCapturado = '';
                let numeroOP = 'Não gerado';

                try {
                    await page.waitForSelector('.titulo2', { timeout: 5000 });
                    textoCapturado = await page.$eval('.titulo2', el => el.innerText);

                    const match = textoCapturado.match(/\b\d{4}\.\d{4}\.\d{4,}\b/);
                    if (match) {
                        numeroOP = match[0];
                    } else {
                        numeroOP = textoCapturado;
                    }
                } catch (e) {
                    if (configPerfil.configuracoes_fixas.rascunho === 'N') {
                        logTotal(`⚠️ Aviso: Não consegui ler o número da OP na linha ${numLinha}.`);
                    }
                }

                logTotal(`✅ Sucesso Linha ${numLinha} - OP: ${numeroOP}`);
                await navUtils.delay(1000);

                const screenshotPath = path.join(diretorios.evidencias, `${idProcesso}_SUCESSO.png`);
                await page.screenshot({ path: screenshotPath, fullPage: true });

                // Registra Sucesso
                resultados.push({ 
                    status: 'SUCESSO', 
                    linha: numLinha, 
                    dados: linha, 
                    mensagem: 'Processado com sucesso', 
                    numeroOP: numeroOP 
                });
                logTotal('   ✅ Sucesso!');

            } catch (erroLinha) {
                logTotal(`   ❌ Erro na linha: ${erroLinha.message}`);
                
                const screenshotPath = path.join(diretorios.evidencias, `${idProcesso}_ERRO.png`);
                await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});

                resultados.push({ 
                    status: 'ERRO', 
                    linha: numLinha, 
                    dados: linha, 
                    mensagem: erroLinha.message, 
                    numeroOP: '' 
                });
            }
        }

        // 6. Finalização e Relatórios
        logTotal('💾 Gerando relatórios finais...');
        const resumo = await fileUtils.exportarRelatorios(diretorios.planilhas, resultados);
        
        logTotal('🏁 PROCESSO CONCLUÍDO!');
        logTotal(`   Sucessos: ${resumo.qtdSucesso} | Erros: ${resumo.qtdErro}`);
        logTotal(`   Arquivos salvos em: ${diretorios.base}`);

        return { sucesso: true, resumo };

    } catch (error) {
        logTotal(`❌ ERRO FATAL NO BOT: ${error.message}`);
        return { sucesso: false, erro: error.message };
    } finally {
        if (browser) await browser.close();
    }
}

module.exports = { executarRestituicaoDeducaoReceita };
