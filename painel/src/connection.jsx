import React, {useEffect, useState} from 'react';
import {Check, Copy, Link2Off, LoaderCircle, Power, QrCode, Smartphone} from 'lucide-react';

export function Connection({info, busy, onStart, onStop, onUnlink, onRefresh}) {
  const [method, select] = useState('');
  const [phone, setPhone] = useState('');
  const [confirmation, confirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const number = info.number ? '+'+info.number : '';
  const pair = info.running && !info.paired && !info.online && info.status!=='unavailable';
  const off = info.status==='off';
  const waiting = pair && info.waitingPhone;
  useEffect(()=>{setCopied(false)},[info.code]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(info.code);
      setCopied(true);
    } catch { setCopied(false); }
  }

  if(info.status==='updating')return <section className="connection">
    <div className="pair-box"><div className="loading"><LoaderCircle className="spin"/>Atualizando o bot no Termux…</div></div>
  </section>;
  if(info.status==='unavailable')return <section className="connection">
    <h3>Não consegui verificar a conexão</h3>
    <p>Se o Termux pediu seu número ou mostrou um código, continue por lá. Para cancelar, aperte <b>Ctrl+C</b> naquela tela.</p>
    <details className="diagnostic"><summary>O que o painel encontrou?</summary>
      <p>Uma tarefa reservou a conexão. O painel não conseguiu confirmar se o WhatsApp está ligado.</p>
      <small>{number ? 'Número salvo neste celular' : info.paired===null ? 'Não consegui conferir o número salvo.' : 'Nenhum número salvo.'}</small>
      <small>Comunicação local · {info.bridgeError || 'sem resposta'}</small>
    </details>
    <button className="save" type="button" disabled={busy} onClick={onRefresh}>Verificar de novo</button>
  </section>;
  return <section className="connection">
    {info.startupError && <p role="alert">{info.startupError}</p>}
    {info.running && info.paired && !info.online && info.pairingError && <p role="alert">{info.pairingError}</p>}
    {number && <div className="saved-number"><Smartphone/><span>{info.online ? 'WhatsApp conectado' : 'Número salvo'}<strong>{number}</strong></span></div>}
    {off && info.paired && <button className="save" disabled={busy} onClick={()=>onStart('saved')}><Power/>Ligar bot</button>}
    {off && !info.paired && <>
      <p>Escolha como quer conectar seu WhatsApp.</p>
      <div className="pair-options">
        <button type="button" aria-pressed={method==='code'} disabled={busy} onClick={()=>select('code')}><Smartphone/>Usar meu número</button>
        <button type="button" aria-pressed={method==='qr'} disabled={busy} onClick={()=>select('qr')}><QrCode/>Escanear QR</button>
      </div>
      {method==='qr' && <>
        <p>Abra o QR em uma tela e use o WhatsApp de outro aparelho para escanear.</p>
        <button className="save" disabled={busy} onClick={()=>onStart('qr')}><QrCode/>Mostrar QR</button>
      </>}
    </>}
    {pair && info.source==='terminal' && <p>Você começou pelo Termux. {waiting ? 'Digite seu número aqui ou lá, uma vez só.' : 'O painel acompanha a mesma conexão.'}</p>}
    {(waiting || (off && !info.paired && method==='code')) && <form onSubmit={event=>{event.preventDefault();setCopied(false);onStart('code',phone)}}>
      <label className="field">Seu número do WhatsApp
        <input type="tel" inputMode="numeric" autoComplete="tel" placeholder="5511999999999" maxLength={15}
          value={phone} onChange={event=>setPhone(event.target.value.replace(/\D/g,''))}/>
        <small>Digite o código do país, o DDD e o número, tudo junto.</small>
      </label>
      <button className="save" disabled={busy||!/^[1-9]\d{6,14}$/.test(phone)}>Gerar código</button>
    </form>}
    {pair && !waiting && <div className="pair-box">
      {info.pairingError ? <p role="alert">{info.pairingError}</p> : info.code ? <>
        <span className="pair-code">{info.code}</span>
        <button className="plain" type="button" onClick={copy}>{copied?<Check/>:<Copy/>}{copied?'Código copiado':'Copiar código'}</button>
        <p>Abra <b>Aparelhos conectados</b> no WhatsApp, escolha conectar com número de telefone e digite o código acima.</p>
      </> : info.qr ? <>
        <img className="pair-qr" src={info.qr} alt="QR para conectar o WhatsApp"/>
        <p>No WhatsApp, vá a <b>Aparelhos conectados</b> e escaneie o QR.</p>
      </> : info.status==='connecting' && !info.source ? <p>Confira se o Termux está pedindo seu número. Se já digitou, aguarde o código.</p>
        : <div className="loading"><LoaderCircle className="spin"/>{info.requesting?'Gerando código…':info.method==='qr'?'Preparando QR…':'Aguardando o WhatsApp…'}</div>}
    </div>}
    {info.running && <button className="outline" type="button" disabled={busy} onClick={onStop}><Power/>
      {pair?'Cancelar conexão':'Desligar bot'}</button>}
    {info.paired && <div className="unlink">
      {confirmation ? <>
        <p>{info.online?'O bot será desligado. Para usar de novo, conecte pelo QR ou com seu número.':
          'O aparelho será esquecido neste celular. Para remover o vínculo no WhatsApp, abra Aparelhos conectados.'}</p>
        <button className="outline" disabled={busy} onClick={()=>{confirm(false);onUnlink()}}>
          {info.online?'Confirmar desvinculação':'Confirmar e esquecer sessão'}</button>
        <button className="plain" disabled={busy} onClick={()=>confirm(false)}>Voltar</button>
      </> : <button className="plain" disabled={busy || (info.running&&!info.online)} onClick={()=>confirm(true)}>
        <Link2Off/>{info.online?'Desvincular do WhatsApp':'Esquecer sessão salva'}</button>}
    </div>}
  </section>;
}
