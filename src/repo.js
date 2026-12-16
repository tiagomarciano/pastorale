'use strict';
/** Acesso a dados: consultas SQL e conversão linha → objeto no formato que o frontend usa. */
const J = s => { try { return JSON.parse(s); } catch { return []; } };

function createRepo(db) {
  /* ---------------- comunidades ---------------- */
  // dioceseId: só as comunidades daquela diocese (sem ele: todas — uso interno)
  const communityFromRow = c => ({ id: c.id, name: c.name, short: c.short, hex: c.hex, rural: !!c.rural, path: J(c.path), parishId: c.parish_id || null, dioceseId: c.diocese_id || null,
                                   patron: c.patron || '', patronFeast: c.patron_feast || '' });
  const communities = (dioceseId = null) => (dioceseId
    ? db.prepare('SELECT * FROM communities WHERE diocese_id = ? ORDER BY sort, id').all(dioceseId)
    : db.prepare('SELECT * FROM communities ORDER BY sort, id').all()).map(communityFromRow);
  const community = id => { const c = db.prepare('SELECT * FROM communities WHERE id = ?').get(id || ''); return c ? communityFromRow(c) : null; };

  /* ---------------- usuários ---------------- */
  function userFromRow(r) {
    if (!r) return null;
    // Escopo (sempre dentro da diocese da conta): administrador → a diocese inteira; Pároco → as comunidades da sua paróquia;
    // agente → as comunidades vinculadas
    const dio = r.diocese_id || '';
    const comms = (r.role === 'admin' || r.role === 'bispo')
      ? db.prepare('SELECT id FROM communities WHERE diocese_id = ? ORDER BY sort, id').all(dio).map(x => x.id)
      : r.role === 'paroco'
        ? db.prepare('SELECT id FROM communities WHERE parish_id = ? AND diocese_id = ? ORDER BY sort, id').all(r.parish_id || '', dio).map(x => x.id)
        : db.prepare(`SELECT uc.community_id AS id FROM user_communities uc JOIN communities c ON c.id = uc.community_id
                      WHERE uc.user_id = ? AND c.diocese_id = ? ORDER BY c.sort, c.id`).all(r.id, dio).map(x => x.id);
    const parishIds = (r.role === 'admin' || r.role === 'bispo')
      ? db.prepare('SELECT id FROM parishes WHERE diocese_id = ? ORDER BY name').all(dio).map(x => x.id)
      : r.role === 'paroco' ? (r.parish_id && db.prepare('SELECT 1 FROM parishes WHERE id = ? AND diocese_id = ?').get(r.parish_id, dio) ? [r.parish_id] : [])
        : [...new Set(comms.map(id => db.prepare('SELECT parish_id FROM communities WHERE id = ?').get(id)?.parish_id).filter(Boolean))];
    return { id: r.id, dioceseId: r.diocese_id || null, username: r.username, name: r.name, role: r.role, funcao: r.funcao || 'agente', title: r.title, visitorType: r.visitor_type, communities: comms,
             parishId: r.parish_id || null, parishIds,
             address: (() => {   // cidade e estado: os da paróquia da pessoa
               const pc = db.prepare('SELECT c.name, c.uf FROM parishes p JOIN cities c ON c.id = p.city_id WHERE p.id = ?').get(r.parish_id || parishIds[0] || '');
               return { street: r.addr_street || '', number: r.addr_number || '', district: r.addr_district || '', complement: r.addr_complement || '',
                        zip: r.addr_zip || '', reference: r.addr_reference || '', city: pc?.name || '', uf: pc?.uf || '' };
             })(), phone: r.phone || '', email: r.email || '', gender: r.gender || '', birthDate: r.birth_date || '',
             active: !!r.active, mfaEnabled: !!r.totp_enabled, mustChangePassword: !!r.must_change_password, lastLoginAt: r.last_login_at || null };
  }
  const user = id => userFromRow(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  const userRow = id => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const userRowByUsername = u => db.prepare('SELECT * FROM users WHERE username = ?').get(u);
  const users = ({ includeInactive = false, dioceseId } = {}) =>
    db.prepare(`SELECT * FROM users WHERE diocese_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'paroco' THEN 1 ELSE 2 END, name`).all(dioceseId || '').map(userFromRow);
  // Nome do Pároco da paróquia (conta de usuário); sem paróquia informada, o primeiro Pároco ativo
  const parocoName = (parishId) => (parishId
    && db.prepare("SELECT name FROM users WHERE role = 'paroco' AND active = 1 AND parish_id = ? ORDER BY CASE funcao WHEN 'paroco' THEN 0 WHEN 'vigario' THEN 1 ELSE 2 END, created_at LIMIT 1").get(parishId))?.name || 'Padre Responsável';

  function setUserCommunities(userId, ids) {
    db.prepare('DELETE FROM user_communities WHERE user_id = ?').run(userId);
    // só comunidades da mesma diocese da conta
    const ins = db.prepare(`INSERT INTO user_communities (user_id, community_id)
                            SELECT ?, c.id FROM communities c WHERE c.id = ? AND c.diocese_id = (SELECT diocese_id FROM users WHERE id = ?)`);
    ids.forEach(c => ins.run(userId, c, userId));
  }

  /* ---------------- assistidos + visitas ---------------- */
  const visitFromRow = v => ({ id: v.id, date: v.date, visitorType: v.visitor_type, services: J(v.services), note: v.note, by: v.by_label, agentId: v.agent_id || null, createdBy: v.created_by });
  function hydrate(rows) {
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const ph = ids.map(() => '?').join(',');
    const byA = new Map(ids.map(id => [id, []]));
    db.prepare(`SELECT * FROM visits WHERE assistido_id IN (${ph}) ORDER BY date DESC, created_at DESC`).all(...ids)
      .forEach(v => byA.get(v.assistido_id).push(visitFromRow(v)));
    const cons = new Map();   // consentimento mais recente de cada assistido
    db.prepare(`SELECT c.*, u.name AS recorded_by_name FROM consents c LEFT JOIN users u ON u.id = c.recorded_by
                WHERE c.assistido_id IN (${ph}) ORDER BY c.created_at, c.id`).all(...ids).forEach(c => cons.set(c.assistido_id, c));
    return rows.map(r => ({
      id: r.id, name: r.name, age: r.age, phone: r.phone, address: r.address, communityId: r.community_id,
      conditions: J(r.conditions), notes: r.notes, lat: r.lat, lng: r.lng, createdAt: r.created_at,
      active: !!r.active, anonymized: !!r.anonymized_at, archivedAt: r.archived_at || null, consent: consentSummary(cons.get(r.id)), visits: byA.get(r.id)
    }));
  }
  /* ---------------- LGPD: consentimento ---------------- */
  const consentFromRow = c => ({ id: c.id, grantedBy: c.granted_by, responsibleName: c.responsible_name, relationship: c.relationship,
    method: c.method, date: c.date, purpose: c.purpose, recordedBy: c.recorded_by_name || '', createdAt: c.created_at,
    revokedAt: c.revoked_at || null, revokedBy: c.revoked_by_name || '', revokeReason: c.revoke_reason || '' });
  function consentSummary(c) {
    if (!c) return { status: 'pendente' };
    return { status: c.revoked_at ? 'revogado' : 'ok', ...consentFromRow(c) };
  }
  const consents = assistidoId => db.prepare(`SELECT c.*, u.name AS recorded_by_name, r.name AS revoked_by_name FROM consents c
      LEFT JOIN users u ON u.id = c.recorded_by LEFT JOIN users r ON r.id = c.revoked_by
      WHERE c.assistido_id = ? ORDER BY c.created_at DESC, c.id DESC`).all(assistidoId).map(consentFromRow);
  const insertConsent = (id, assistidoId, c, userId) => db.prepare(`INSERT INTO consents
      (id, assistido_id, granted_by, responsible_name, relationship, method, date, purpose, recorded_by, created_at, diocese_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT diocese_id FROM assistidos WHERE id = ?))`)
    .run(id, assistidoId, c.grantedBy, c.responsibleName, c.relationship, c.method, c.date, c.purpose, userId, new Date().toISOString(), assistidoId);
  const revokeConsent = (assistidoId, userId, reason) => db.prepare(`UPDATE consents SET revoked_at = ?, revoked_by = ?, revoke_reason = ?
      WHERE assistido_id = ? AND revoked_at IS NULL`).run(new Date().toISOString(), userId, reason, assistidoId);

  /* ---------------- LGPD: auditoria ---------------- */
  const insertAudit = e => db.prepare(`INSERT INTO audit_log (id, at, user_id, user_name, action, entity, entity_id, label, detail, parish_id, ip, offline, diocese_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(e.id, e.at, e.userId || null, e.userName || '', e.action, e.entity, e.entityId || null, e.label || '', e.detail || '', e.parishId || null, e.ip || '', e.offline ? 1 : 0, e.dioceseId);
  const auditFromRow = r => ({ id: r.id, at: r.at, userId: r.user_id, userName: r.user_name, action: r.action, entity: r.entity,
    entityId: r.entity_id, label: r.label, detail: r.detail, parishId: r.parish_id, ip: r.ip, offline: !!r.offline });
  /** Consulta a trilha: filtros opcionais por paróquias, ação, pessoa, registro, período e texto. */
  function audit({ dioceseId, parishIds = null, action, userId, entityId, from, to, q, limit = 200, offset = 0 } = {}) {
    const where = ['diocese_id = ?'], vals = [dioceseId || ''];   // sempre só a diocese de quem consulta
    if (parishIds) { where.push(`parish_id IN (${parishIds.map(() => '?').join(',') || "''"})`); vals.push(...parishIds); }
    if (action) { where.push('action = ?'); vals.push(action); }
    if (userId) { where.push('user_id = ?'); vals.push(userId); }
    if (entityId) { where.push('entity_id = ?'); vals.push(entityId); }
    if (from) { where.push('at >= ?'); vals.push(from); }
    if (to) { where.push('at < ?'); vals.push(to); }
    if (q) { where.push('(lower(label) LIKE ? OR lower(user_name) LIKE ? OR lower(detail) LIKE ?)'); const t = `%${String(q).toLowerCase()}%`; vals.push(t, t, t); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_log ${w}`).get(...vals).n;
    const rows = db.prepare(`SELECT * FROM audit_log ${w} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...vals, limit, offset).map(auditFromRow);
    return { total, rows };
  }

  function assistidos(communityIds, { includeInactive = false } = {}) {
    if (!communityIds.length) return [];
    const ph = communityIds.map(() => '?').join(',');
    return hydrate(db.prepare(`SELECT * FROM assistidos WHERE community_id IN (${ph}) ${includeInactive ? '' : 'AND active = 1'} ORDER BY name`).all(...communityIds));
  }
  const assistido = id => hydrate(db.prepare('SELECT * FROM assistidos WHERE id = ?').all(id))[0] || null;

  function insertAssistido(a) {
    db.prepare(`INSERT INTO assistidos (id, name, age, phone, address, community_id, conditions, notes, lat, lng, created_at, created_by, diocese_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT diocese_id FROM communities WHERE id = ?))`)
      .run(a.id, a.name, a.age, a.phone, a.address, a.communityId, JSON.stringify(a.conditions), a.notes, a.lat, a.lng, a.createdAt, a.createdBy, a.communityId);
  }
  function updateAssistido(id, patch) {
    const cols = { name: 'name', age: 'age', phone: 'phone', address: 'address', communityId: 'community_id', conditions: 'conditions',
                   notes: 'notes', lat: 'lat', lng: 'lng', active: 'active' };
    const sets = [], vals = [];
    for (const [k, col] of Object.entries(cols)) {
      if (!(k in patch)) continue;
      sets.push(`${col} = ?`);
      vals.push(k === 'conditions' ? JSON.stringify(patch[k]) : k === 'active' ? (patch[k] ? 1 : 0) : patch[k]);
    }
    if (!sets.length) return;
    // data do arquivamento (a retenção automática conta a partir dela)
    if ('active' in patch) sets.push(patch.active ? 'archived_at = NULL' : 'archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP)');
    db.prepare(`UPDATE assistidos SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, id);
  }

  const insertVisit = v => db.prepare(`INSERT INTO visits (id, assistido_id, date, visitor_type, services, note, by_label, agent_id, created_by, diocese_id)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT diocese_id FROM assistidos WHERE id = ?))`)
    .run(v.id, v.assistidoId, v.date, v.visitorType, JSON.stringify(v.services), v.note, v.by, v.agentId || null, v.createdBy, v.assistidoId);
  // Agentes ativos das comunidades informadas (dados mínimos, para o formulário de visita)
  function agentsFor(communityIds) {
    if (!communityIds.length) return [];
    const ph = communityIds.map(() => '?').join(',');
    return db.prepare(`SELECT DISTINCT u.id, u.name FROM users u JOIN user_communities uc ON uc.user_id = u.id
                       WHERE u.role = 'agente' AND u.active = 1 AND uc.community_id IN (${ph}) ORDER BY u.name`).all(...communityIds)
      .map(r => user(r.id)).map(u => ({ id: u.id, name: u.name, title: u.title, visitorType: u.visitorType, communities: u.communities }));
  }
  const visit = id => db.prepare('SELECT * FROM visits WHERE id = ?').get(id);
  const deleteVisit = id => db.prepare('DELETE FROM visits WHERE id = ?').run(id);

  /* ---------------- alertas ---------------- */
  const alertFromRow = r => ({ id: r.id, assistidoId: r.assistido_id, date: r.date, by: r.by_label, note: r.note, createdBy: r.created_by || null,
                               resolved: !!r.resolved, resolvedAt: r.resolved_at || undefined });
  function alerts(communityIds, { resolvedLimit = 20 } = {}) {
    if (!communityIds.length) return [];
    const ph = communityIds.map(() => '?').join(',');
    const base = `SELECT al.* FROM alerts al JOIN assistidos a ON a.id = al.assistido_id WHERE a.community_id IN (${ph}) AND a.active = 1`;
    const open = db.prepare(`${base} AND al.resolved = 0 ORDER BY al.date DESC`).all(...communityIds);
    const done = db.prepare(`${base} AND al.resolved = 1 ORDER BY al.resolved_at DESC LIMIT ?`).all(...communityIds, resolvedLimit);
    return [...open, ...done].map(alertFromRow);
  }
  const alert = id => db.prepare('SELECT * FROM alerts WHERE id = ?').get(id);
  const openAlertsFor = assistidoId => db.prepare('SELECT * FROM alerts WHERE assistido_id = ? AND resolved = 0').all(assistidoId);
  const insertAlert = al => db.prepare(`INSERT INTO alerts (id, assistido_id, date, by_label, note, visit_id, created_by, diocese_id)
                                         VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT diocese_id FROM assistidos WHERE id = ?))`)
    .run(al.id, al.assistidoId, al.date, al.by, al.note, al.visitId || null, al.createdBy || null, al.assistidoId);
  const resolveAlert = (id, date, userId) =>
    db.prepare('UPDATE alerts SET resolved = 1, resolved_at = ?, resolved_by = ? WHERE id = ? AND resolved = 0').run(date, userId, id);

  return {
    consents, insertConsent, revokeConsent, insertAudit, audit,
    communities, community, user, userRow, userRowByUsername, users, parocoName, setUserCommunities,
    assistidos, assistido, insertAssistido, updateAssistido,
    insertVisit, visit, deleteVisit, agentsFor,
    alerts, alert, openAlertsFor, insertAlert, resolveAlert
  };
}

module.exports = { createRepo };
