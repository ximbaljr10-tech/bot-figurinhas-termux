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

- [Atualizar o bot](https://psevens.online/termux/#atualizar) pelo celular. O bot é desligado durante a instalação. Depois, escolha como quer ligar.
- [Deixar o bot ligado](https://psevens.online/termux/#ligado) depois de conectar o WhatsApp.
- [Editar com ChatGPT](https://psevens.online/termux/#ia) pelo Codex no Termux.

O [guia em TXT](INSTALAR-TERMUX.txt) explica como usar QR, escolher o prefixo e manter o bot rodando em segundo plano.

## [Painel no celular](https://psevens.online/termux/#painel)

Se você instalou uma versão antiga pelo Git, [atualize uma vez](https://psevens.online/termux/#atualizar).
Abra o Termux e use um comando por vez. Se o bot já estiver rodando na tela, abra uma nova sessão do Termux.

```bash
cd "$HOME/bot-figurinhas-termux"
./painel.sh
```

O navegador abre no próprio celular. Se precisar, toque no link do Termux. Não compartilhe o link.
Ele contém uma chave temporária. Abrir outro link invalida o anterior. Fechar o painel ou ficar 10 minutos sem usar a página encerra o acesso local. O bot continua no estado em que estava.

- **Conexão** mostra se o bot está desligado, conectando ou conectado. Ligue com a sessão salva, conecte pelo QR ou com seu número, desligue ou desvincule o aparelho. O mesmo WhatsApp também pode ser usado pelo `./ligar.sh`.
- **Meu bot** permite editar o nome, a foto e o texto de `!menu`. Toque em **Ver como fica no grupo** antes de salvar. Você pode restaurar a foto e o texto originais separadamente. Os comandos de administração ficam em `!menuadm` e os ajustes em `!menuconfig`. O símbolo dos comandos e o dono adicional também ficam nessa tela. Os donos de `bot.conf` continuam valendo. Grupos com vários prefixos mantêm a lista deles.
- **Grupos** carrega os nomes quando o bot está conectado. Escolha um para configurar figurinhas automáticas, brincadeiras, boas-vindas e moderação.
- **Mensagens** personaliza a espera e a resposta para comandos desconhecidos.
- **Comandos** liga ou desliga sete tipos de comando. As preferências ficam na pasta privada de dados do bot.

O painel abre com o bot desligado e salva as suas preferências. O bot aplica essas mudanças ao ligar. Só a lista de grupos depende do WhatsApp conectado. A página só é servida em 127.0.0.1. A memória exibida é a da conexão e do núcleo C++ quando disponível.

Se começou a conectar no Termux, toque em **Continuar conexão**. Digite o número uma vez, no painel ou no terminal. Os dois mostram o mesmo código. Se o painel perder contato, ele mostra o que conseguiu verificar. Quem está atualizando uma versão antiga pode cancelar o pedido pendente com **Ctrl+C** no terminal que solicitou o número antes de atualizar.

Para desenvolver a interface, use `npm ci` e `npm run build` dentro de `painel/` e inclua `painel/dist/` na publicação. Quem usa o bot já recebe a página pronta.
