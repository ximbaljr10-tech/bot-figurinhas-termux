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

Na primeira instalação, o Termux pode levar alguns minutos preparando o bot. Quando aparecer **Pronto**, rode `./ligar.sh` e digite seu número com o código do país e o DDD, tudo junto. Deixe o Termux rodando e digite o código no WhatsApp em **Aparelhos conectados**. Para testar, responda a um vídeo no grupo com `!s`.

## Guias para quem já instalou

- [Atualizar o bot](https://psevens.online/termux/#atualizar) pelo celular.
- [Deixar o bot ligado](https://psevens.online/termux/#ligado) depois de conectar o WhatsApp.
- [Editar com ChatGPT](https://psevens.online/termux/#ia) pelo Codex no Termux.

O [guia em TXT](INSTALAR-TERMUX.txt) explica como usar QR, escolher o prefixo e manter o bot rodando em segundo plano.
