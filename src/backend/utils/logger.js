const fs = require('fs');
const os = require('os');
const path = require('path');

function obterPastaLogs() {
    const pastaPrincipal = path.join(process.cwd(), 'logs');
    try {
        if (!fs.existsSync(pastaPrincipal)) {
            fs.mkdirSync(pastaPrincipal, { recursive: true });
        }
        return pastaPrincipal;
    } catch (erro) {
        const pastaFallback = path.join(os.tmpdir(), 'automator_gfin_logs');
        try {
            if (!fs.existsSync(pastaFallback)) {
                fs.mkdirSync(pastaFallback, { recursive: true });
            }
            return pastaFallback;
        } catch (erroFallback) {
            return os.tmpdir();
        }
    }
}

function gravarLogSistema(mensagem) {
    const dataHoje = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    const pastaLogs = obterPastaLogs();

    const hora = new Date().toLocaleTimeString();
    const linhaLog = `[${hora}] ${mensagem}\n`;
    const arquivoLog = path.join(pastaLogs, `sistema-${dataHoje}.log`);

    try {
        fs.appendFileSync(arquivoLog, linhaLog, 'utf8');
    } catch (err) {
        console.error('Falha ao gravar log em disco:', err);
    }
}

module.exports = { gravarLogSistema, obterPastaLogs };
