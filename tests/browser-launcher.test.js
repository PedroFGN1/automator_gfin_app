const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    iniciarNavegadorComDiagnostico,
    sanitizarValorEnv,
    coletarVariaveisAmbiente,
    testarLoopbackLocal
} = require('../src/backend/utils/browser-launcher');

describe('browser-launcher', () => {
    let tempLogsDir;

    beforeEach(() => {
        tempLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gfin-browser-launcher-test-'));
    });

    afterEach(() => {
        try {
            fs.rmSync(tempLogsDir, { recursive: true, force: true });
        } catch (e) {}
    });

    test('sanitiza credenciais em variaveis de proxy', () => {
        expect(sanitizarValorEnv('HTTPS_PROXY', 'http://usuario:segredo123@proxy.orgao.gov.br:8080'))
            .toBe('http://***:***@proxy.orgao.gov.br:8080');
        expect(sanitizarValorEnv('HTTP_PROXY', 'http://proxy.orgao.gov.br:3128'))
            .toBe('http://proxy.orgao.gov.br:3128');
        expect(sanitizarValorEnv('NODE_ENV', 'production')).toBe('production');
    });

    test('coleta apenas variaveis de ambiente de diagnostico permitidas', () => {
        const envs = coletarVariaveisAmbiente({
            HTTPS_PROXY: 'http://user:pass@10.0.0.1:8080',
            API_SECRET_TOKEN: 'nao-deve-aparecer',
            TEMP: 'C:\\Temp'
        });

        expect(envs.HTTPS_PROXY).toBe('http://***:***@10.0.0.1:8080');
        expect(envs.TEMP).toBe('C:\\Temp');
        expect(envs.API_SECRET_TOKEN).toBeUndefined();
    });

    test('testa bind em loopback local com sucesso', async () => {
        const res = await testarLoopbackLocal();
        expect(res.sucesso).toBe(true);
        expect(typeof res.porta).toBe('number');
    });

    test('grava relatorio de diagnostico em caso de sucesso no launch', async () => {
        const fakeBrowser = {
            process: () => ({ pid: 43210, on: jest.fn() }),
            wsEndpoint: () => 'ws://127.0.0.1:9222/devtools/browser/abc',
            version: async () => 'Chrome/130.0.0.0',
            pages: jest.fn().mockResolvedValue([{}]),
            on: jest.fn()
        };
        const fakePuppeteer = {
            executablePath: () => process.execPath,
            launch: jest.fn().mockResolvedValue(fakeBrowser)
        };

        const browser = await iniciarNavegadorComDiagnostico(
            fakePuppeteer,
            { headless: false, args: ['--start-maximized'] },
            { nomeBot: 'Teste Sucesso', diretorioLogs: tempLogsDir, executarProbes: false }
        );

        expect(browser).toBe(fakeBrowser);
        expect(fakePuppeteer.launch).toHaveBeenCalledWith(expect.objectContaining({
            headless: false,
            timeout: 60000,
            waitForInitialPage: false,
            args: expect.arrayContaining([
                '--start-maximized',
                '--disable-background-networking',
                '--disable-gpu',
                '--no-sandbox'
            ])
        }));

        const arquivos = fs.readdirSync(tempLogsDir).filter((f) => f.startsWith('debug-navegador-teste-sucesso-'));
        expect(arquivos).toHaveLength(1);

        const conteudo = fs.readFileSync(path.join(tempLogsDir, arquivos[0]), 'utf8');
        expect(conteudo).toContain('RELATORIO DE DIAGNOSTICO DE INICIALIZACAO DO NAVEGADOR');
        expect(conteudo).toContain('SUCESSO (puppeteer-padrao) ao iniciar navegador');
        expect(conteudo).toContain('PID=43210');
        expect(conteudo).toContain('Chrome/130.0.0.0');
    });

    test('grava erro completo, notifica logTotal e re-lanca erro em caso de timeout', async () => {
        const erroTimeout = new Error('Timed out after waiting 30000ms');
        erroTimeout.name = 'TimeoutError';

        const fakePuppeteer = {
            executablePath: () => path.join(tempLogsDir, 'chrome-inexistente.exe'),
            launch: jest.fn().mockRejectedValue(erroTimeout)
        };

        const logs = [];
        const logTotal = (msg) => logs.push(msg);

        await expect(
            iniciarNavegadorComDiagnostico(
                fakePuppeteer,
                { headless: false, args: ['--start-maximized'] },
                {
                    nomeBot: 'Restituicao IPVA',
                    logTotal,
                    diretorioLogs: tempLogsDir,
                    executarProbes: false,
                    permitirFallbackSistema: false
                }
            )
        ).rejects.toThrow('Timed out after waiting 30000ms');

        expect(erroTimeout.caminhoDebugNavegador).toBeTruthy();
        expect(fs.existsSync(erroTimeout.caminhoDebugNavegador)).toBe(true);

        const conteudo = fs.readFileSync(erroTimeout.caminhoDebugNavegador, 'utf8');
        expect(conteudo).toContain('FALHA (puppeteer-padrao) ao iniciar navegador');
        expect(conteudo).toContain('Erro Name: TimeoutError');
        expect(conteudo).toContain('Erro Message: Timed out after waiting 30000ms');
        expect(conteudo).toContain('"existe":false');

        expect(logs.some((l) => l.includes('Relatorio de diagnostico salvo em:'))).toBe(true);
        expect(logs.some((l) => l.includes(erroTimeout.caminhoDebugNavegador))).toBe(true);
    });

    test('usa fallback de navegador do sistema quando o launch padrao falha', async () => {
        const erroTimeout = new Error('Timed out after waiting 60000ms');
        erroTimeout.name = 'TimeoutError';

        const fakeBrowserFallback = {
            process: () => ({ pid: 99999, on: jest.fn() }),
            wsEndpoint: () => 'ws://127.0.0.1:9333/devtools/browser/fallback',
            version: async () => 'Chrome/158.0.0.0',
            pages: jest.fn().mockResolvedValue([]),
            newPage: jest.fn().mockResolvedValue({}),
            on: jest.fn()
        };

        const fakePuppeteer = {
            executablePath: () => process.execPath,
            launch: jest.fn()
                .mockRejectedValueOnce(erroTimeout)
                .mockResolvedValueOnce(fakeBrowserFallback)
        };

        const logs = [];
        const browser = await iniciarNavegadorComDiagnostico(
            fakePuppeteer,
            { headless: false, args: ['--start-maximized'] },
            { nomeBot: 'Teste Fallback', logTotal: (m) => logs.push(m), diretorioLogs: tempLogsDir, executarProbes: false }
        );

        expect(browser).toBe(fakeBrowserFallback);
        expect(fakePuppeteer.launch).toHaveBeenCalledTimes(2);
        expect(fakeBrowserFallback.newPage).toHaveBeenCalledTimes(1);
        expect(logs.some((l) => l.includes('Tentando fallback'))).toBe(true);
        expect(logs.some((l) => l.includes('Navegador iniciado com sucesso via fallback'))).toBe(true);
    });
});
