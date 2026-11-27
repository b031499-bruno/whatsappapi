const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Servir arquivos estáticos da pasta 'public'
app.use(express.static('public'));

let sock;
let isConnected = false;
let currentQR = null;

async function connectToWhatsApp() {
    // Salva a sessão na pasta 'auth_info_baileys' para não precisar ler o QR Code toda vez
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');

    sock = makeWASocket({
        auth: state,
        printQRInTerminal: false, // Não precisa imprimir no terminal, vai para a tela
        logger: pino({ level: 'silent' }) // Oculta logs excessivos no terminal
    });

    // Salva as credenciais sempre que forem atualizadas
    sock.ev.on('creds.update', saveCreds);

    // Gerencia o estado da conexão e o QR Code
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            isConnected = false;
            // Converte a string do QR Code em uma imagem Base64 para o HTML
            currentQR = await QRCode.toDataURL(qr);
            io.emit('qr', currentQR);
        }

        if (connection === 'close') {
            isConnected = false;
            currentQR = null;
            io.emit('disconnected');

            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Conexão fechada. Reconectando:', shouldReconnect);
            if (shouldReconnect) {
                connectToWhatsApp();
            }
        } else if (connection === 'open') {
            isConnected = true;
            currentQR = null;
            console.log('WhatsApp conectado com sucesso!');
            io.emit('connected');
        }
    });

    // Escuta novas mensagens recebidas
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
            // Ignora mensagens enviadas por você mesmo e mensagens de status
            if (!msg.key.fromMe && msg.key.remoteJid !== 'status@broadcast') {
                // Extrai o texto da mensagem (suporta texto simples e respostas)
                const text = msg.message?.conversation ||
                             msg.message?.extendedTextMessage?.text ||
                             '[Mídia ou formato não suportado]';

                const senderName = msg.pushName || msg.key.remoteJid.split('@')[0];

                // Envia a mensagem para a interface web
                io.emit('new_message', {
                    id: msg.key.id,
                    remoteJid: msg.key.remoteJid,
                    sender: senderName,
                    text: text,
                    timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
                });
            }
        }
    });
}

// Eventos do Socket.io (Comunicação com o Frontend)
io.on('connection', (socket) => {
    // Assim que a página abre, informa o status atual
    if (isConnected) {
        socket.emit('connected');
    } else if (currentQR) {
        socket.emit('qr', currentQR);
    }

    // Recebe o comando da tela para enviar uma resposta
    socket.on('send_reply', async ({ remoteJid, text }) => {
        if (sock && isConnected) {
            try {
                await sock.sendMessage(remoteJid, { text });
                socket.emit('reply_sent', { remoteJid, text });
            } catch (error) {
                console.error('Erro ao enviar mensagem:', error);
            }
        }
    });
});

// Inicia a conexão com o WhatsApp e o servidor web
connectToWhatsApp();

server.listen(3000, () => {
    console.log('Servidor rodando! Acesse: http://localhost:3000');
});
