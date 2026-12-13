'use strict';

const fs = require('node:fs');
const { join } = require('node:path');

const normalizeJid = value => {
  const text = String(value || '').trim().toLowerCase().replace(/:\d+(?=@)/u, '');
  return /^\d+@(lid|s\.whatsapp\.net)$/u.test(text) ? text : '';
};
const cleanIds = values => [...new Set((Array.isArray(values) ? values : []).map(normalizeJid).filter(Boolean))];
const stableId = ids => {
  const values = cleanIds(ids);
  return values.find(id => id.endsWith('@lid')) || values[0] || '';
};
const overlap = (left, right) => left.some(id => right.includes(id));

function load(root, chat) {
  if (!/^\d+(?:-\d+)?@g\.us$/u.test(chat)) throw new Error('Grupo inválido para advertências.');
  const file = join(root, 'dados', 'grupos', `${chat}.json`);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(parsed)) {
    if (!parsed[0] || typeof parsed[0] !== 'object') throw new Error('Configuração do grupo inválida.');
    return { file, parsed, data: parsed[0], array: true };
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('Configuração do grupo inválida.');
  return { file, parsed, data: parsed, array: false };
}

function save(store) {
  const temp = `${store.file}.report-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(store.parsed, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, store.file);
}

function limitOf(data) {
  const value = Number(data.limiteAdvertenciasPalavras);
  return Number.isSafeInteger(value) && value > 0 ? value : 3;
}

function recordsOf(data) {
  return Array.isArray(data.advertenciasPalavras) ? data.advertenciasPalavras : [];
}

function readQuantity(record) {
  const value = Number(record?.quantidade ?? record?.quantity);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function mergeRecords(records, ids) {
  const mergedIds = new Set(cleanIds(ids));
  const used = new Set();
  let quantity = 0;
  let changed;
  do {
    changed = false;
    for (let index = 0; index < records.length; index++) {
      if (used.has(index)) continue;
      const currentIds = cleanIds(records[index]?.ids);
      if (!overlap([...mergedIds], currentIds)) continue;
      used.add(index);
      for (const id of currentIds) mergedIds.add(id);
      quantity += readQuantity(records[index]);
      changed = true;
    }
  } while (changed);
  return { used, ids: [...mergedIds], quantity };
}

function totalFor(data, ids) {
  return mergeRecords(recordsOf(data), ids).quantity;
}

function addToData(data, ids, quantity) {
  const records = recordsOf(data);
  const merged = mergeRecords(records, ids);
  const next = records.filter((_, index) => !merged.used.has(index));
  const total = merged.quantity + quantity;
  next.push({ ids: merged.ids, quantidade: total });
  data.advertenciasPalavras = next;
  return total;
}

function removeFromData(data, ids, quantity) {
  const records = recordsOf(data);
  const merged = mergeRecords(records, ids);
  if (!merged.quantity) return { removed: 0, remaining: 0 };
  const removed = Math.min(merged.quantity, quantity);
  const remaining = merged.quantity - removed;
  const next = records.filter((_, index) => !merged.used.has(index));
  if (remaining) next.push({ ids: merged.ids, quantidade: remaining });
  data.advertenciasPalavras = next;
  return { removed, remaining };
}

function addWarnings(root, chat, ids, quantity, eventPrefix) {
  const store = load(root, chat);
  const actorIds = cleanIds(ids);
  if (!actorIds.length) throw new Error('Identidade ausente ao registrar advertência.');
  const events = Array.isArray(store.data.denunciaAdvertenciasEventos)
    ? store.data.denunciaAdvertenciasEventos : [];
  const known = new Set(events);
  let added = 0;
  for (let index = 1; index <= quantity; index++) {
    const key = `${eventPrefix}:${index}`;
    if (known.has(key)) continue;
    known.add(key);
    events.push(key);
    added++;
  }
  if (added) {
    store.data.denunciaAdvertenciasEventos = events.slice(-1024);
    addToData(store.data, actorIds, added);
    save(store);
  }
  return { added, count: totalFor(store.data, actorIds), limit: limitOf(store.data), ids: actorIds };
}

function warningStatus(root, chat, ids) {
  const store = load(root, chat);
  const actorIds = cleanIds(ids);
  return { count: totalFor(store.data, actorIds), limit: limitOf(store.data) };
}

function removeWarnings(root, chat, ids, quantity = Number.MAX_SAFE_INTEGER) {
  const store = load(root, chat);
  const result = removeFromData(store.data, cleanIds(ids), quantity);
  if (result.removed) save(store);
  return result;
}

function reverseReport(root, chat, pollId, targetIds, targetQuantity, actors) {
  const store = load(root, chat);
  const seen = Array.isArray(store.data.denunciaReversoes) ? store.data.denunciaReversoes : [];
  if (seen.includes(pollId)) return { already: true, applied: false };
  const target = removeFromData(store.data, targetIds, targetQuantity);
  if (!target.removed) return { applied: false, noOriginalWarning: true };

  const unique = [];
  for (const actor of actors || []) {
    const ids = cleanIds(actor?.ids);
    const stable = stableId(ids);
    if (stable && !unique.some(item => overlap(item.ids, ids))) unique.push({ ...actor, ids, stable });
  }
  const outcomes = [];
  const events = Array.isArray(store.data.denunciaAdvertenciasEventos)
    ? store.data.denunciaAdvertenciasEventos : [];
  const known = new Set(events);
  for (const actor of unique) {
    let added = 0;
    for (let index = 1; index <= 2; index++) {
      const key = `${pollId}:reverter:${actor.stable}:${index}`;
      if (known.has(key)) continue;
      known.add(key);
      events.push(key);
      added++;
    }
    if (added) addToData(store.data, actor.ids, added);
    outcomes.push({ ...actor, added, count: totalFor(store.data, actor.ids), limit: limitOf(store.data) });
  }
  store.data.denunciaAdvertenciasEventos = events.slice(-1024);
  store.data.denunciaReversoes = [...seen, pollId].slice(-512);
  save(store);
  return { applied: true, removedFromTarget: target.removed, targetRemaining: target.remaining, outcomes };
}

function ownerMatches(root, ids) {
  const candidates = new Set(cleanIds(ids));
  const digits = new Set([...candidates].map(id => id.split('@')[0]));
  const files = [
    join(root, 'dono', 'nescessario.json'), join(root, 'dono', 'necessario.json'),
    join(root, 'dono', 'config.json'), join(root, 'dono', 'donos.json'),
    join(root, 'dados', 'config.json'), join(root, 'setting.json'),
  ];
  const visit = (value, key = '') => {
    if (typeof value === 'string' && /dono|owner|propriet[aá]rio/iu.test(key)) {
      const id = normalizeJid(value);
      if (id && candidates.has(id)) return true;
      const number = value.replace(/\D/gu, '');
      if (number.length >= 8 && digits.has(number)) return true;
    }
    if (Array.isArray(value)) return value.some(item => visit(item, key));
    if (value && typeof value === 'object') return Object.entries(value).some(([childKey, child]) => visit(child, childKey));
    return false;
  };
  for (const file of files) {
    try { if (visit(JSON.parse(fs.readFileSync(file, 'utf8')))) return true; }
    catch { /* Optional configuration file. */ }
  }
  return false;
}

module.exports = { addWarnings, removeWarnings, reverseReport, ownerMatches, stableId, warningStatus };
