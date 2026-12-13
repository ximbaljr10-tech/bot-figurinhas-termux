'use strict';

const color = process.stdout.isTTY && process.env.TERM !== 'dumb' &&
  !Object.hasOwn(process.env, 'NO_COLOR');

const paint = (value, style) => color ? `\x1b[${style}m${value}\x1b[0m` : value;
const muted = value => paint(value, '38;5;250');
const green = value => paint(value, '1;38;5;156');
const block = value => paint(value, '1;30;48;5;156');

function screen(title, ...lines) {
  if (color) process.stdout.write('\x1b[2J\x1b[H');
  const brand = color ? `${block(' P7 ')}  ${paint('P7Bot', '1')}` : 'P7Bot';
  console.info(['', `  ${brand}`, `  ${muted('P7 ama você ♡')}`, '',
    `  ${green(title)}`, '', ...lines.map(line => line && `  ${line}`), ''].join('\n'));
}

module.exports = {
  connecting() {
    screen('Conectando ao WhatsApp…');
  },
  phone() {
    screen('1 de 2 · Seu número',
      'Digite o número do seu WhatsApp.',
      'Código do país + DDD + número.',
      muted('Tudo junto. Exemplo: 5511999999999'));
  },
  phonePrompt: () => `  ${green('›')} `,
  invalidPhone() {
    console.info(`  ${paint('Use só números, tudo junto.', '1;33')}`);
  },
  requesting() {
    screen('2 de 2 · Seu código', 'Pedindo o código ao WhatsApp…');
  },
  code(code) {
    const display = color ? block(`   ${code}   `) : `Código de pareamento: ${code}`;
    screen('2 de 2 · Seu código', display, '',
      'No WhatsApp, abra Aparelhos conectados.',
      'Toque em Conectar um aparelho e',
      'escolha conectar com número de telefone.',
      muted('Aguardando… Deixe o Termux aberto.'));
  },
  qr() {
    screen('Conectar pelo QR', 'Escaneie em Aparelhos conectados.');
  },
  connected() {
    screen('✓ WhatsApp conectado', `No grupo, responda a um vídeo com ${green('!s')}.`);
  },
};
