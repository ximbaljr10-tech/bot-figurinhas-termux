import React, {useState} from 'react';
import {Check, Copy, Link2Off, LoaderCircle, Power, QrCode, Smartphone} from 'lucide-react';

export function Connection({info, busy, onStart, onStop, onUnlink}) {
  const [method, select] = useState('');
  const [phone, setPhone] = useState('');
  const [confirmation, confirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const number = info.number ? '+'+info.number : '';
  const pair = info.running && !info.paired && !info.online && info.status!=='unavailable';
  const off = !info.running;

  async function copy() {
    try {
      await navigator.clipboard.writeText(info.code);
      setCopied(true);
    } catch { setCopied(false); }
  }

  if(info.status==='updating')return <section className="connection">
    <div className="pair-box"><div className="loading"><LoaderCircle className="spin"/>Atualizando o bot no Termux…</div></div>
  </section>;
  return <section className="connection">
    {info.startupError && <p role="alert">{info.startupError}</p>}
    {info.status==='unavailable' && <p>O bot abriu sem responder ao painel. Desligue e ligue novamente.</p>}
    {info.running && info.paired && !info.online && info.pairingError && <p role="alert">{info.pairingError}</p>}
    {number && <div className="saved-number"><Smartphone/><span>{info.online ? 'WhatsApp conectado' : 'Número salvo'}<strong>{number}</strong></span></div>}
    {off && info.paired && <button className="save" disabled={busy} onClick={()=>onStart('saved')}><Power/>Ligar bot</button>}
    {off && !info.paired && <>
      <p>Escolha como quer conectar seu WhatsApp.</p>
      <div className="pair-options">
        <button type="button" aria-pressed={method==='code'} disabled={busy} onClick={()=>select('code')}><Smartphone/>Usar meu número</button>
        <button type="button" aria-pressed={method==='qr'} disabled={busy} onClick={()=>select('qr')}><QrCode/>Escanear QR</button>
      </div>
      {method==='code' && <form onSubmit={event=>{event.preventDefault();setCopied(false);onStart('code',phone)}}>
        <label className="field">Seu número do WhatsApp
          <input type="tel" inputMode="numeric" autoComplete="tel" placeholder="5511999999999" maxLength={15}
            value={phone} onChange={event=>setPhone(event.target.value.replace(/\D/g,''))}/>
          <small>Digite o código do país, o DDD e o número, tudo junto.</small>
        </label>
        <button className="save" disabled={busy||!/^[1-9]\d{6,14}$/.test(phone)}>Gerar código</button>
      </form>}
      {method==='qr' && <>
        <p>Abra o QR em uma tela e use o WhatsApp de outro aparelho para escanear.</p>
        <button className="save" disabled={busy} onClick={()=>onStart('qr')}><QrCode/>Mostrar QR</button>
      </>}
    </>}
    {pair && <div className="pair-box">
      {info.pairingError ? <p role="alert">{info.pairingError}</p> : info.code ? <>
        <span className="pair-code">{info.code}</span>
        <button className="plain" type="button" onClick={copy}>{copied?<Check/>:<Copy/>}{copied?'Código copiado':'Copiar código'}</button>
        <p>Abra <b>Aparelhos conectados</b> no WhatsApp, escolha conectar com número de telefone e digite o código acima.</p>
      </> : info.qr ? <>
        <img className="pair-qr" src={info.qr} alt="QR para conectar o WhatsApp"/>
        <p>No WhatsApp, vá a <b>Aparelhos conectados</b> e escaneie o QR.</p>
      </> : <div className="loading"><LoaderCircle className="spin"/>{info.method==='code'?'Gerando código…':info.method==='qr'?'Preparando QR…':'Ligando o bot…'}</div>}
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
