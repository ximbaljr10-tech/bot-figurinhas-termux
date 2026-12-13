# Bot de figurinhas com áudio

Crie no WhatsApp figurinhas com som a partir de vídeos de até 30 segundos. O bot roda no Android pelo Termux e usa a sua própria sessão do WhatsApp.

## Instalar no Android

Abra o [Termux oficial](https://github.com/termux/termux-app#installation) e cole os comandos.

```bash
pkg install -y git
cd "$HOME"
git clone https://github.com/ximbaljr10-tech/bot-figurinhas-termux.git
cd bot-figurinhas-termux
bash instalar.sh
```

Quando aparecer **Pronto**, rode `./ligar.sh codigo`. Conecte pelo WhatsApp em **Aparelhos conectados**. Para testar, responda a um vídeo no grupo com `!s`.

O [guia em TXT](INSTALAR-TERMUX.txt) explica como usar QR, escolher o prefixo e manter o bot rodando em segundo plano.
