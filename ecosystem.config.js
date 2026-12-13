module.exports = {
  apps: [{
    name: 'p7bot',
    cwd: __dirname,
    script: './ligar.sh',
    interpreter: 'bash',
    env: { P7_BACKGROUND: '1' },
    treekill: false,
    kill_timeout: 6000,
    restart_delay: 5000,
    stop_exit_codes: [75],
  }],
};
