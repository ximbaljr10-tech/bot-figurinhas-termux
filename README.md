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

## [Painel no celular](https://psevens.online/termux/#painel)

Se você instalou uma versão antiga pelo Git, [atualize uma vez](https://psevens.online/termux/#atualizar).
Com o bot ligado, abra outra sessão no Termux e use um comando por vez.

```bash
cd "$HOME/bot-figurinhas-termux"
./painel.sh
```

O navegador abre no próprio celular. Se precisar, toque no link do Termux. Não compartilhe o link.
Ele contém uma chave temporária. Abrir outro link invalida o anterior. Fechar o painel ou ficar 10 minutos sem usar a página encerra o acesso local e mantém o bot ligado.

- **Meu bot** muda o nome e a foto do menu, o símbolo dos comandos e um dono adicional. Os donos de `bot.conf` continuam valendo. Grupos com vários prefixos mantêm a lista deles.
- **Grupos** carrega nomes sob demanda. Escolha um para configurar figurinhas automáticas, brincadeiras, boas-vindas e moderação.
- **Mensagens** personaliza a espera e a resposta para comandos desconhecidos.
- **Comandos** liga ou desliga sete tipos de comando. As preferências ficam na pasta privada de dados do bot.

O painel usa a conexão e o processo do bot. A página só é servida em 127.0.0.1. A memória exibida é a soma da memória residente da conexão e do núcleo C++ quando disponível, sem incluir o navegador. Toque na seta circular para atualizar.

Para desenvolver a interface, use `npm ci` e `npm run build` dentro de `painel/` e inclua `painel/dist/` na publicação. Quem usa o bot já recebe a página pronta.
