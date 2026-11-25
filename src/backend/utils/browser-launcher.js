const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const logger = require('./logger');

const ENV_CHAVES_DIAGNOSTICO = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'ALL_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
    'all_proxy',
    'PUPPETEER_EXECUTABLE_PATH',
    'PUPPETEER_CACHE_DIR',
    'PUPPETEER_SKIP_DOWNLOAD',
    'PUPPETEER_PRODUCT',
    'TEMP',
    'TMP',
    'LOCALAPPDATA',
    'USERPROFILE',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ComSpec',
    'NODE_ENV'
];

const ARGS_ESTABILIDADE_CORPORATIVA = [
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--disable-setuid-sandbox'
];

const TIMEOUT_LAUNCH_PADRAO_MS = 60000;

function montarOpcoesLaunch(launchOptions = {}) {
    const argsUsuario = Array.isArray(launchOptions.args) ? launchOptions.args : [];
    const argsMesclados = Array.from(new Set([...argsUsuario, ...ARGS_ESTABILIDADE_CORPORATIVA]));

    return {
        ...launchOptions,
        timeout: Number.isFinite(launchOptions.timeout) ? launchOptions.timeout : TIMEOUT_LAUNCH_PADRAO_MS,
        waitForInitialPage: launchOptions.waitForInitialPage !== undefined ? launchOptions.waitForInitialPage : false,
        args: argsMesclados
    };
}

function sanitizarNomeArquivo(nome) {
    return String(nome || 'bot')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase()
        .slice(0, 50) || 'bot';
}

function formatarTimestampArquivo(data = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${data.getFullYear()}-${pad(data.getMonth() + 1)}-${pad(data.getDate())}_${pad(data.getHours())}-${pad(data.getMinutes())}-${pad(data.getSeconds())}`;
}

function sanitizarValorEnv(chave, valor) {
    if (valor === undefined || valor === null) return '<nao definida>';
    const str = String(valor);
    if (/proxy/i.test(chave)) {
        // Mascara credenciais embutidas em URLs de proxy: http://user:pass@host:port
        return str.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/g, '$1***:***@');
    }
    return str;
}

function coletarVariaveisAmbiente(env = process.env) {
    const resultado = {};
    for (const chave of ENV_CHAVES_DIAGNOSTICO) {
        if (Object.prototype.hasOwnProperty.call(env, chave) && env[chave] !== undefined && env[chave] !== '') {
            resultado[chave] = sanitizarValorEnv(chave, env[chave]);
        }
    }
    return resultado;
}

function obterVersaoApp() {
    try {
        const pkg = require('../../../package.json');
        return pkg.version || 'desconhecida';
    } catch (e) {
        return 'desconhecida';
    }
}

function obterVersaoPuppeteer() {
    try {
        const pkg = require('puppeteer/package.json');
        return pkg.version || 'desconhecida';
    } catch (e) {
        return 'desconhecida';
    }
}

function listarDiretorioSeguro(dirPath, profundidadeMax = 2, nivelAtual = 0) {
    if (!dirPath || !fs.existsSync(dirPath)) {
        return ['<diretorio inexistente>'];
    }

    const itens = [];
    try {
        const entradas = fs.readdirSync(dirPath, { withFileTypes: true }).slice(0, 30);
        for (const entrada of entradas) {
            const prefixo = '  '.repeat(nivelAtual);
            const tipo = entrada.isDirectory() ? '[DIR]' : '[ARQ]';
            itens.push(`${prefixo}${tipo} ${entrada.name}`);
            if (entrada.isDirectory() && nivelAtual + 1 < profundidadeMax) {
                const subItens = listarDiretorioSeguro(path.join(dirPath, entrada.name), profundidadeMax, nivelAtual + 1);
                itens.push(...subItens);
            }
        }
    } catch (e) {
        itens.push(`<erro ao listar: ${e.message}>`);
    }
    return itens;
}

function inspecionarExecutavel(caminhoExec) {
    const info = {
        caminho: caminhoExec || '<nao resolvido>',
        existe: false,
        tamanhoBytes: null,
        modificadoEm: null,
        permissaoLeitura: false,
        permissaoExecucao: false,
        caminhoUNC: false,
        temCaracteresNaoAscii: false,
        erro: null
    };

    if (!caminhoExec) return info;

    info.caminhoUNC = caminhoExec.startsWith('\\\\');
    info.temCaracteresNaoAscii = /[^\x00-\x7F]/.test(caminhoExec);

    try {
        info.existe = fs.existsSync(caminhoExec);
        if (info.existe) {
            const stat = fs.statSync(caminhoExec);
            info.tamanhoBytes = stat.size;
            info.modificadoEm = stat.mtime.toISOString();
            try {
                fs.accessSync(caminhoExec, fs.constants.R_OK);
                info.permissaoLeitura = true;
            } catch (e) {}
            try {
                fs.accessSync(caminhoExec, fs.constants.X_OK);
                info.permissaoExecucao = true;
            } catch (e) {}
        }
    } catch (e) {
        info.erro = e.message;
    }

    return info;
}

function detectarNavegadoresSistema() {
    const candidatos = [];
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';

    const caminhos = [
        { nome: 'Google Chrome (Program Files)', caminho: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { nome: 'Google Chrome (Program Files x86)', caminho: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { nome: 'Google Chrome (LocalAppData)', caminho: localAppData ? path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '' },
        { nome: 'Microsoft Edge (Program Files x86)', caminho: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
        { nome: 'Microsoft Edge (Program Files)', caminho: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') }
    ];

    for (const item of caminhos) {
        if (item.caminho && fs.existsSync(item.caminho)) {
            candidatos.push(item);
        }
    }
    return candidatos;
}

function testarEscritaTemp() {
    const tmpDir = os.tmpdir();
    const arquivoTeste = path.join(tmpDir, `automator_gfin_probe_${process.pid}_${Date.now()}.tmp`);
    try {
        fs.writeFileSync(arquivoTeste, 'ok', 'utf8');
        const lido = fs.readFileSync(arquivoTeste, 'utf8');
        fs.unlinkSync(arquivoTeste);
        return { diretorio: tmpDir, sucesso: lido === 'ok', erro: null };
    } catch (e) {
        return { diretorio: tmpDir, sucesso: false, erro: `${e.code || ''} ${e.message}`.trim() };
    }
}

function testarLoopbackLocal(timeoutMs = 3000) {
    return new Promise((resolve) => {
        const inicio = Date.now();
        const server = net.createServer();
        let concluido = false;

        const finalizar = (resultado) => {
            if (concluido) return;
            concluido = true;
            clearTimeout(timer);
            try {
                server.close();
            } catch (e) {}
            resolve({ ...resultado, duracaoMs: Date.now() - inicio });
        };

        const timer = setTimeout(() => {
            finalizar({ sucesso: false, porta: null, erro: `Timeout apos ${timeoutMs}ms` });
        }, timeoutMs);

        server.once('error', (err) => {
            finalizar({ sucesso: false, porta: null, erro: `${err.code || ''} ${err.message}`.trim() });
        });

        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            finalizar({ sucesso: true, porta: addr && typeof addr === 'object' ? addr.port : null, erro: null });
        });
    });
}

function executarComandoProbe(comando, args, opcoes = {}) {
    const { timeoutMs = 6000, pararAoDetectar = null } = opcoes;
    return new Promise((resolve) => {
        const inicio = Date.now();
        let stdout = '';
        let stderr = '';
        let finalizado = false;
        let encerradoPorDeteccao = false;
        let timeoutAtingido = false;
        let child = null;

        const limitar = (txt, max = 4000) => (txt.length > max ? `${txt.slice(0, max)}\n... [truncado ${txt.length} chars]` : txt);

        const finalizar = (dados) => {
            if (finalizado) return;
            finalizado = true;
            clearTimeout(timer);
            resolve({
                comando,
                args,
                duracaoMs: Date.now() - inicio,
                timeoutAtingido,
                encerradoPorDeteccao,
                stdout: limitar(stdout.trim()),
                stderr: limitar(stderr.trim()),
                ...dados
            });
        };

        const matarProcesso = () => {
            if (!child || child.killed) return;
            try {
                if (process.platform === 'win32' && child.pid) {
                    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
                        windowsHide: true,
                        stdio: 'ignore'
                    });
                    return;
                }
                child.kill('SIGTERM');
            } catch (e) {}
            setTimeout(() => {
                try {
                    if (child && !child.killed) child.kill('SIGKILL');
                } catch (e) {}
            }, 500);
        };

        const timer = setTimeout(() => {
            timeoutAtingido = true;
            matarProcesso();
            finalizar({ exitCode: null, signal: 'TIMEOUT', spawnError: null });
        }, timeoutMs);

        try {
            child = spawn(comando, args, {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (err) {
            finalizar({
                exitCode: null,
                signal: null,
                spawnError: `${err.code || ''} ${err.message}`.trim()
            });
            return;
        }

        const verificarDeteccao = (texto) => {
            if (pararAoDetectar && texto.includes(pararAoDetectar)) {
                encerradoPorDeteccao = true;
                matarProcesso();
            }
        };

        if (child.stdout) {
            child.stdout.on('data', (chunk) => {
                const str = chunk.toString('utf8');
                stdout += str;
                verificarDeteccao(str);
            });
        }

        if (child.stderr) {
            child.stderr.on('data', (chunk) => {
                const str = chunk.toString('utf8');
                stderr += str;
                verificarDeteccao(str);
            });
        }

        child.once('error', (err) => {
            finalizar({
                exitCode: null,
                signal: null,
                spawnError: `${err.code || ''} ${err.message}`.trim()
            });
        });

        child.once('close', (code, signal) => {
            finalizar({
                exitCode: code,
                signal: signal || null,
                spawnError: null
            });
        });
    });
}

function resolverExecutablePath(puppeteerLib, launchOptions) {
    if (launchOptions && launchOptions.executablePath) {
        return { origem: 'launchOptions.executablePath', caminho: launchOptions.executablePath };
    }

    if (puppeteerLib && typeof puppeteerLib.executablePath === 'function') {
        try {
            return { origem: 'puppeteerLib.executablePath()', caminho: puppeteerLib.executablePath() };
        } catch (e) {
            // fallback abaixo
        }
    }

    try {
        const puppeteerBase = require('puppeteer');
        if (typeof puppeteerBase.executablePath === 'function') {
            return { origem: 'puppeteer.executablePath()', caminho: puppeteerBase.executablePath() };
        }
    } catch (e) {
        return { origem: 'erro', caminho: null, erro: e.message };
    }

    return { origem: 'nao-disponivel', caminho: null };
}

function obterConfigPuppeteerRc() {
    const caminhoRc = path.join(__dirname, '../../../.puppeteerrc.cjs');
    if (!fs.existsSync(caminhoRc)) {
        return { existe: false, caminho: caminhoRc, cacheDirectory: null };
    }
    try {
        const cfg = require(caminhoRc);
        return {
            existe: true,
            caminho: caminhoRc,
            cacheDirectory: cfg && cfg.cacheDirectory ? cfg.cacheDirectory : null
        };
    } catch (e) {
        return { existe: true, caminho: caminhoRc, cacheDirectory: null, erro: e.message };
    }
}

async function executarProbesPosFalha(execInfo, navegadoresSistema) {
    const resultados = {};

    if (execInfo && execInfo.caminho && execInfo.existe) {
        resultados.probeVersaoPuppeteerChrome = await executarComandoProbe(
            execInfo.caminho,
            ['--version'],
            { timeoutMs: 6000 }
        );

        const tempProfileDir = path.join(os.tmpdir(), `automator_gfin_chrome_probe_${process.pid}_${Date.now()}`);
        try {
            fs.mkdirSync(tempProfileDir, { recursive: true });
            resultados.probeHeadlessDevTools = await executarComandoProbe(
                execInfo.caminho,
                [
                    '--headless=new',
                    '--no-sandbox',
                    '--disable-gpu',
                    '--disable-dev-shm-usage',
                    '--remote-debugging-port=0',
                    `--user-data-dir=${tempProfileDir}`,
                    'about:blank'
                ],
                { timeoutMs: 8000, pararAoDetectar: 'DevTools listening on' }
            );
        } finally {
            try {
                fs.rmSync(tempProfileDir, { recursive: true, force: true });
            } catch (e) {}
        }
    } else {
        resultados.probeVersaoPuppeteerChrome = { ignorado: true, motivo: 'Executavel do Puppeteer nao encontrado em disco.' };
    }

    if (process.platform === 'win32') {
        resultados.processosChromeAtivos = await executarComandoProbe(
            'tasklist',
            ['/FI', 'IMAGENAME eq chrome.exe', '/FO', 'CSV', '/NH'],
            { timeoutMs: 4000 }
        );
    }

    if (Array.isArray(navegadoresSistema) && navegadoresSistema.length > 0) {
        const primeiro = navegadoresSistema[0];
        resultados.probeNavegadorSistema = {
            navegador: primeiro.nome,
            ...(await executarComandoProbe(primeiro.caminho, ['--version'], { timeoutMs: 4000 }))
        };
    }

    return resultados;
}

/**
 * Inicia o navegador Puppeteer com instrumentacao completa de diagnostico.
 * Gera um arquivo de debug na pasta de logs (antes e depois do launch) para
 * permitir investigacao detalhada de falhas como "Timed out after waiting 30000ms".
 *
 * @param {object} puppeteerLib - Instancia do puppeteer ou puppeteer-extra.
 * @param {object} [launchOptions={}] - Opcoes repassadas para puppeteerLib.launch().
 * @param {object} [contexto={}] - Contexto opcional: { nomeBot, logTotal, diretorioLogs, executarProbes }.
 * @returns {Promise<import('puppeteer').Browser>}
 */
async function iniciarNavegadorComDiagnostico(puppeteerLib, launchOptions = {}, contexto = {}) {
    const nomeBot = contexto.nomeBot || 'bot';
    const logTotal = typeof contexto.logTotal === 'function' ? contexto.logTotal : null;
    const executarProbes = contexto.executarProbes !== false;

    const pastaLogs = contexto.diretorioLogs
        || (typeof logger.obterPastaLogs === 'function' ? logger.obterPastaLogs() : null)
        || path.join(process.cwd(), 'logs');
    try {
        if (!fs.existsSync(pastaLogs)) {
            fs.mkdirSync(pastaLogs, { recursive: true });
        }
    } catch (e) {}

    const nomeArquivo = `debug-navegador-${sanitizarNomeArquivo(nomeBot)}-${formatarTimestampArquivo()}.log`;
    const caminhoArquivoDebug = path.join(pastaLogs, nomeArquivo);

    const linhas = [];
    const registrar = (texto) => {
        linhas.push(`[${new Date().toISOString()}] ${texto}`);
    };
    const salvarArquivo = () => {
        try {
            fs.writeFileSync(caminhoArquivoDebug, `${linhas.join('\n')}\n`, 'utf8');
        } catch (e) {
            console.error('[browser-launcher] Falha ao gravar arquivo de debug:', e);
        }
    };

    registrar('====================================================================');
    registrar('RELATORIO DE DIAGNOSTICO DE INICIALIZACAO DO NAVEGADOR (PUPPETEER)');
    registrar('====================================================================');
    registrar(`Bot/Contexto: ${nomeBot}`);
    registrar(`App Version: ${obterVersaoApp()}`);
    registrar(`Puppeteer Version: ${obterVersaoPuppeteer()}`);
    registrar(`Node: ${process.version} | Electron: ${process.versions.electron || 'N/A'} | Chrome(Electron): ${process.versions.chrome || 'N/A'}`);
    registrar(`SO: ${os.platform()} ${os.release()} (${os.arch()}) | Host: ${os.hostname()}`);
    registrar(`CPU Cores: ${os.cpus().length} | Memoria Livre/Total: ${Math.round(os.freemem() / 1048576)}MB / ${Math.round(os.totalmem() / 1048576)}MB`);
    registrar(`CWD: ${process.cwd()}`);
    registrar(`__dirname: ${__dirname}`);
    registrar(`process.execPath: ${process.execPath}`);

    const testeTemp = testarEscritaTemp();
    registrar(`Teste escrita TEMP (${testeTemp.diretorio}): sucesso=${testeTemp.sucesso}${testeTemp.erro ? ` | erro=${testeTemp.erro}` : ''}`);

    const rcInfo = obterConfigPuppeteerRc();
    registrar(`Config .puppeteerrc.cjs: ${JSON.stringify(rcInfo)}`);
    if (rcInfo.cacheDirectory) {
        registrar(`Conteudo do cacheDirectory (${rcInfo.cacheDirectory}):`);
        for (const item of listarDiretorioSeguro(rcInfo.cacheDirectory, 2)) {
            registrar(`  ${item}`);
        }
    }

    const execResolvido = resolverExecutablePath(puppeteerLib, launchOptions);
    const execInfo = inspecionarExecutavel(execResolvido.caminho);
    registrar(`ExecutablePath resolvido (${execResolvido.origem}): ${JSON.stringify(execInfo)}`);

    const navegadoresSistema = detectarNavegadoresSistema();
    registrar(`Navegadores instalados detectados no sistema: ${JSON.stringify(navegadoresSistema)}`);

    const envs = coletarVariaveisAmbiente();
    registrar(`Variaveis de ambiente relevantes (sanitizadas): ${JSON.stringify(envs)}`);

    const testeLoopback = await testarLoopbackLocal();
    registrar(`Teste bind loopback 127.0.0.1: ${JSON.stringify(testeLoopback)}`);

    const opcoesEfetivas = montarOpcoesLaunch(launchOptions);
    registrar(`Launch options (originais): ${JSON.stringify(launchOptions)}`);
    registrar(`Launch options (efetivas): ${JSON.stringify(opcoesEfetivas)}`);
    registrar('--- Iniciando puppeteer.launch() ---');

    // Grava antes do launch para garantir registro mesmo em travamento/fechamento abrupto
    salvarArquivo();

    if (typeof logger.gravarLogSistema === 'function') {
        logger.gravarLogSistema(`[DEBUG-NAVEGADOR][${nomeBot}] Iniciando navegador. Relatorio: ${caminhoArquivoDebug}`);
    }

    const finalizarBrowserComSucesso = async (browser, inicioMs, origemTentativa, tempProfileFallback = null) => {
        const duracaoMs = Date.now() - inicioMs;

        if (typeof browser.pages === 'function') {
            try {
                const paginas = await browser.pages();
                if (paginas.length === 0 && typeof browser.newPage === 'function') {
                    registrar('Nenhuma aba inicial detectada apos launch; criando aba via browser.newPage()...');
                    await browser.newPage();
                }
            } catch (erroPagina) {
                registrar(`Aviso ao verificar/criar aba inicial: ${erroPagina && erroPagina.message ? erroPagina.message : erroPagina}`);
            }
        }

        let pid = null;
        let wsEndpoint = null;
        let versaoBrowser = null;
        try {
            const proc = typeof browser.process === 'function' ? browser.process() : null;
            pid = proc ? proc.pid : null;
            if (proc && typeof proc.on === 'function') {
                proc.on('exit', (code, signal) => {
                    registrar(`[EVENTO] Processo do navegador encerrou (code=${code}, signal=${signal})`);
                    salvarArquivo();
                    if (tempProfileFallback) {
                        try { fs.rmSync(tempProfileFallback, { recursive: true, force: true }); } catch (e) {}
                    }
                });
                proc.on('error', (err) => {
                    registrar(`[EVENTO] Erro no processo do navegador: ${err && err.message ? err.message : err}`);
                    salvarArquivo();
                });
            }
        } catch (e) {}

        try {
            wsEndpoint = typeof browser.wsEndpoint === 'function' ? browser.wsEndpoint() : null;
        } catch (e) {}

        try {
            versaoBrowser = typeof browser.version === 'function' ? await browser.version() : null;
        } catch (e) {}

        registrar(`SUCESSO (${origemTentativa}) ao iniciar navegador em ${duracaoMs}ms | PID=${pid} | Versao=${versaoBrowser} | WS=${wsEndpoint}`);
        salvarArquivo();

        if (typeof browser.on === 'function') {
            browser.on('disconnected', () => {
                registrar('[EVENTO] Browser desconectado (disconnected).');
                salvarArquivo();
            });
        }

        return browser;
    };

    const inicioLaunch = Date.now();
    try {
        const browser = await puppeteerLib.launch(opcoesEfetivas);
        return await finalizarBrowserComSucesso(browser, inicioLaunch, 'puppeteer-padrao');
    } catch (erro) {
        const duracaoMs = Date.now() - inicioLaunch;
        registrar(`FALHA (puppeteer-padrao) ao iniciar navegador apos ${duracaoMs}ms`);
        registrar(`Erro Name: ${erro && erro.name ? erro.name : 'desconhecido'}`);
        registrar(`Erro Code: ${erro && erro.code ? erro.code : 'nenhum'}`);
        registrar(`Erro Message: ${erro && erro.message ? erro.message : String(erro)}`);
        if (erro && erro.cause) {
            registrar(`Erro Cause: ${erro.cause && erro.cause.stack ? erro.cause.stack : String(erro.cause)}`);
        }
        registrar(`Erro Stack:\n${erro && erro.stack ? erro.stack : '<sem stack>'}`);
        salvarArquivo();

        // Tentativa de fallback: usar navegador instalado no sistema (Chrome/Edge) com perfil temporario isolado
        const tentarFallbackSistema = contexto.permitirFallbackSistema !== false
            && !launchOptions.executablePath
            && Array.isArray(navegadoresSistema)
            && navegadoresSistema.length > 0;

        if (tentarFallbackSistema) {
            const navegadorFallback = navegadoresSistema[0];
            const tempProfileFallback = path.join(os.tmpdir(), `automator_gfin_profile_${process.pid}_${Date.now()}`);
            registrar(`--- Tentando fallback com navegador do sistema: ${navegadorFallback.nome} (${navegadorFallback.caminho}) ---`);
            if (logTotal) {
                logTotal(`⚠️ Navegador interno falhou (${erro.message}). Tentando fallback com ${navegadorFallback.nome}...`);
            }
            salvarArquivo();

            const inicioFallback = Date.now();
            try {
                fs.mkdirSync(tempProfileFallback, { recursive: true });
                const opcoesFallback = {
                    ...opcoesEfetivas,
                    executablePath: navegadorFallback.caminho,
                    userDataDir: tempProfileFallback
                };
                const browserFallback = await puppeteerLib.launch(opcoesFallback);
                if (logTotal) {
                    logTotal(`✅ Navegador iniciado com sucesso via fallback (${navegadorFallback.nome}).`);
                }
                return await finalizarBrowserComSucesso(
                    browserFallback,
                    inicioFallback,
                    `fallback:${navegadorFallback.nome}`,
                    tempProfileFallback
                );
            } catch (erroFallback) {
                const duracaoFallbackMs = Date.now() - inicioFallback;
                registrar(`FALHA no fallback (${navegadorFallback.nome}) apos ${duracaoFallbackMs}ms: ${erroFallback && erroFallback.message ? erroFallback.message : erroFallback}`);
                registrar(`Stack Fallback:\n${erroFallback && erroFallback.stack ? erroFallback.stack : '<sem stack>'}`);
                try { fs.rmSync(tempProfileFallback, { recursive: true, force: true }); } catch (e) {}
                salvarArquivo();
            }
        }

        if (executarProbes) {
            registrar('--- Executando probes diagnosticos pos-falha ---');
            try {
                const probes = await executarProbesPosFalha(execInfo, navegadoresSistema);
                registrar(`Resultados dos probes:\n${JSON.stringify(probes, null, 2)}`);
            } catch (erroProbe) {
                registrar(`Erro ao executar probes diagnosticos: ${erroProbe && erroProbe.message ? erroProbe.message : erroProbe}`);
            }
            salvarArquivo();
        }

        const msgResumo = `🔍 [DEBUG] Falha ao iniciar navegador apos ${duracaoMs}ms (${erro && erro.name ? erro.name : 'Error'}): ${erro && erro.message ? erro.message : erro}`;
        const msgArquivo = `📄 [DEBUG] Relatorio de diagnostico salvo em: ${caminhoArquivoDebug}`;

        if (logTotal) {
            logTotal(msgResumo);
            logTotal(msgArquivo);
            logTotal(`👉 Envie este arquivo de debug para analise tecnica.`);
        } else if (typeof logger.gravarLogSistema === 'function') {
            logger.gravarLogSistema(`[DEBUG-NAVEGADOR][${nomeBot}] ${msgResumo}`);
            logger.gravarLogSistema(`[DEBUG-NAVEGADOR][${nomeBot}] ${msgArquivo}`);
        }

        if (erro && typeof erro === 'object') {
            erro.caminhoDebugNavegador = caminhoArquivoDebug;
        }

        throw erro;
    }
}

module.exports = {
    iniciarNavegadorComDiagnostico,
    montarOpcoesLaunch,
    sanitizarValorEnv,
    coletarVariaveisAmbiente,
    inspecionarExecutavel,
    detectarNavegadoresSistema,
    testarLoopbackLocal
};
