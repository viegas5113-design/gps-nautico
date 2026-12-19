/**
 * Diário de Pesca com Memória Futura — 100% Offline (HTML/JS/CSS + localStorage)
 * Chave permanente: gps_nautico_diario_pesca_v1
 */
(() => {
  const CHAVE_DIARIO = 'gps_nautico_diario_pesca_v1';
  const CHAVE_DIARIO_REMOVIDOS = 'gps_nautico_diario_removidos_v1';
  const CHAVE_PASTA_EVENTOS = 'vigilante_pasta_eventos_v1';
  const CHAVE_CAIXA_PALHACOS = 'gps_nautico_caixa_palhacos_v1';
  const RAIO_PROXIMIDADE_M = 250;
  const COOLDOWN_PROXIMIDADE_MS = 10 * 60 * 1000; // 10 min por pesqueiro
  const INTERVALO_SYNC_SERVIDOR_MS = 15000;

  let registos = [];
  let caixaPalhacos = [];
  let palhacosIdsSelecionados = [];
  let fotoPendenteCaixaDataUrl = '';
  let filtroTexto = '';
  let formularioAberto = false;
  let idEdicao = null;
  let ultimoAvisoPorLocal = {}; // { chaveLocal: timestamp }
  let ultimaChaveProximidadeAtiva = null;
  let syncServidorEmCurso = false;
  let envioServidorEmCurso = false;
  let envioServidorPendente = false;

  const ESPECIES_RAPIDAS = ['Lula', 'Choco', 'Pargo', 'Safia', 'Robalo', 'Polvo', 'Outros'];
  const ARTES_RAPIDAS = ['Toneiras/Palhaços', 'Rede de Emalhar', 'Cana/Chumbadinha', 'Palangre', 'Covos'];
  const TONEIRA_BASE_PADRAO = 'Branca e Vermelha';
  const PALHACOS_CORES_RAPIDAS = [
    {
      valor: 'Verde',
      cor: '#10b981',
      borda: '#34d399',
      fundo: 'rgba(16,185,129,0.28)',
      texto: '#ecfdf5'
    },
    {
      valor: 'Azul',
      cor: '#2563eb',
      borda: '#60a5fa',
      fundo: 'rgba(37,99,235,0.32)',
      texto: '#eff6ff'
    },
    {
      valor: 'Rosa',
      cor: '#ec4899',
      borda: '#f472b6',
      fundo: 'rgba(236,72,153,0.28)',
      texto: '#fdf2f8'
    },
    {
      valor: 'Laranja',
      cor: '#f97316',
      borda: '#fb923c',
      fundo: 'rgba(249,115,22,0.28)',
      texto: '#fff7ed'
    },
    {
      valor: 'Amarelo',
      cor: '#eab308',
      borda: '#facc15',
      fundo: 'rgba(234,179,8,0.28)',
      texto: '#fefce8'
    }
  ];
  const MARES_RAPIDAS = ['Enchente', 'Vazante', 'Estofo'];
  const ESTADOS_MAR = ['Chão', 'Marezia', 'Picado', 'Vaga'];
  const CORES_AGUA = ['Limpa / Transparente', 'Esverdeada', 'Turva / Mexida', 'Barrenta', 'Escura / Noite'];
  const ALTURAS_PESCA = ['Fundo', 'Meia-água', 'Superfície'];

  function escaparHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function notificar(msg) {
    const toast = document.getElementById('toastNotificacao');
    if (toast) {
      toast.textContent = msg;
      toast.classList.add('visivel');
      clearTimeout(window.__toastDiarioTimer);
      window.__toastDiarioTimer = setTimeout(() => toast.classList.remove('visivel'), 3200);
    }
  }

  // ==========================================
  // CÁLCULO ASTRONÓMICO DA FASE DA LUA
  // ==========================================
  function calcularFaseLua(dataStr) {
    const base = dataStr ? new Date(`${dataStr}T12:00:00Z`) : new Date();
    const ms = isNaN(base.getTime()) ? Date.now() : base.getTime();
    // Lua Nova de referência conhecida: 2000-01-06 18:14 UTC
    const ref = Date.UTC(2000, 0, 6, 18, 14, 0);
    const cicloSinodico = 29.53058867;
    const dias = (ms - ref) / 86400000;
    let idade = dias % cicloSinodico;
    if (idade < 0) idade += cicloSinodico;
    const fracao = idade / cicloSinodico;

    if (fracao < 0.125 || fracao >= 0.875) {
      return { nome: 'Lua Nova', emoji: '🌑', idadeDias: Math.round(idade) };
    }
    if (fracao < 0.375) {
      return { nome: 'Quarto Crescente', emoji: '🌓', idadeDias: Math.round(idade) };
    }
    if (fracao < 0.625) {
      return { nome: 'Lua Cheia', emoji: '🌕', idadeDias: Math.round(idade) };
    }
    return { nome: 'Quarto Minguante', emoji: '🌗', idadeDias: Math.round(idade) };
  }

  function calcularDistanciaMetros(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function servidorDiarioDisponivel() {
    const host = String(window.location.host || '').toLowerCase();
    const hostname = String(window.location.hostname || '').toLowerCase();
    return (
      host === '127.0.0.1:8099' ||
      host === 'localhost:8099' ||
      host === '192.168.1.195:8099' ||
      /^[-a-z0-9.]+\.trycloudflare\.com$/i.test(hostname)
    );
  }

  function lerRemovidosLocais() {
    try {
      const bruto = localStorage.getItem(CHAVE_DIARIO_REMOVIDOS);
      const parsed = bruto ? JSON.parse(bruto) : {};
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function guardarRemovidosLocais(mapa) {
    try {
      localStorage.setItem(CHAVE_DIARIO_REMOVIDOS, JSON.stringify(mapa || {}));
    } catch (_) {}
  }

  async function enviarDiarioParaServidor() {
    if (!servidorDiarioDisponivel()) return;
    if (envioServidorEmCurso) {
      envioServidorPendente = true;
      return;
    }
    envioServidorEmCurso = true;
    try {
      const removidos = lerRemovidosLocais();
      await fetch('/api/diario', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ registos, removidos })
      });
    } catch (_) {
      // Silencioso em modo offline
    } finally {
      envioServidorEmCurso = false;
      if (envioServidorPendente) {
        envioServidorPendente = false;
        enviarDiarioParaServidor();
      }
    }
  }

  function obterBaseUrlApiDiario() {
    if (servidorDiarioDisponivel()) return '';
    try {
      const guardado = String(localStorage.getItem('vigilante_sync_wifi_url_v1') || '').trim();
      if (guardado) return guardado.replace(/\/+$/, '');
    } catch (_) {}
    return 'http://192.168.1.195:8099';
  }

  function atualizarStatusSyncWifiDiario(msg, tipo = 'info') {
    const el = document.getElementById('syncWifiStatus');
    if (!el) return;
    el.textContent = msg;
    el.style.color = tipo === 'ok' ? '#86efac' : tipo === 'aviso' ? '#fde047' : '#cbd5e1';
  }

  function integrarRespostaDiarioServidor(dados) {
    const recebidos = Array.isArray(dados && dados.registos) ? dados.registos : [];
    const remServidor = dados && dados.removidos && typeof dados.removidos === 'object' && !Array.isArray(dados.removidos)
      ? dados.removidos
      : {};

    const remLocais = lerRemovidosLocais();
    let remAlterou = false;
    for (const [rid, ts] of Object.entries(remServidor)) {
      const tsServ = Date.parse(String(ts || '')) || 0;
      const tsLoc = Date.parse(String(remLocais[rid] || '')) || 0;
      if (tsServ > tsLoc) {
        remLocais[rid] = ts;
        remAlterou = true;
      }
    }
    if (remAlterou) guardarRemovidosLocais(remLocais);

    const porId = new Map();
    let alterou = false;
    let novas = 0;
    let atualizadas = 0;

    for (const r of registos) {
      if (!r || r.id === undefined || r.id === null) continue;
      const rid = String(r.id);
      const tsRem = Date.parse(String(remLocais[rid] || '')) || 0;
      const tsReg = Date.parse(String(r.atualizadoEm || '')) || 0;
      if (tsRem > 0 && tsRem >= tsReg) {
        alterou = true;
        continue;
      }
      porId.set(rid, r);
    }

    for (const r of recebidos) {
      if (!r || r.id === undefined || r.id === null) continue;
      const rid = String(r.id);
      const tsNovo = Date.parse(String(r.atualizadoEm || '')) || 0;
      const tsRem = Date.parse(String(remLocais[rid] || '')) || 0;
      if (tsRem > 0 && tsRem >= tsNovo) continue;

      const existente = porId.get(rid);
      if (!existente) {
        porId.set(rid, r);
        novas += 1;
        alterou = true;
      } else {
        const tsAnt = Date.parse(String(existente.atualizadoEm || '')) || 0;
        if (tsNovo > tsAnt) {
          porId.set(rid, r);
          atualizadas += 1;
          alterou = true;
        }
      }
    }

    if (alterou) {
      registos = Array.from(porId.values()).sort((a, b) =>
        `${b.data || ''} ${b.hora || ''}`.localeCompare(`${a.data || ''} ${a.hora || ''}`)
      );
      try {
        localStorage.setItem(CHAVE_DIARIO, JSON.stringify(registos));
      } catch (_) {}
      renderizarTudo();
    }

    return { recebidosTotal: recebidos.length, novas, atualizadas, alterou };
  }

  async function verificarNovidadesServidor() {
    if (!servidorDiarioDisponivel() || syncServidorEmCurso || envioServidorEmCurso) return;
    syncServidorEmCurso = true;
    try {
      const resp = await fetch('/api/diario', { method: 'GET', cache: 'no-store' });
      if (!resp.ok) return;
      const dados = await resp.json();
      integrarRespostaDiarioServidor(dados);
    } catch (_) {
      // Silencioso em modo offline
    } finally {
      syncServidorEmCurso = false;
    }
  }

  async function enviarDiarioManual() {
    const baseUrl = obterBaseUrlApiDiario();
    const enviados = registos.length;
    atualizarStatusSyncWifiDiario(`⏳ A enviar ${enviados} registo(s) do Diário...`);
    try {
      const resp = await fetch(`${baseUrl}/api/diario`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ registos, removidos: lerRemovidosLocais() })
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const dados = await resp.json();
      const totalServidor = dados && dados.total !== undefined ? dados.total : enviados;
      const msg = `📤 Diário enviado: ${enviados} registo(s) (${totalServidor} no servidor).`;
      atualizarStatusSyncWifiDiario(msg, 'ok');
      notificar(msg);
      return { ok: true, enviados, totalServidor };
    } catch (_) {
      const msg = '📡 Sem ligação ao servidor para enviar o Diário.';
      atualizarStatusSyncWifiDiario(msg, 'aviso');
      notificar(msg);
      return { ok: false, enviados: 0 };
    }
  }

  async function receberDiarioManual() {
    const baseUrl = obterBaseUrlApiDiario();
    atualizarStatusSyncWifiDiario('⏳ A receber registos do Diário...');
    try {
      const resp = await fetch(`${baseUrl}/api/diario`, { method: 'GET', cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const dados = await resp.json();
      const res = integrarRespostaDiarioServidor(dados);
      const msg = `📥 Diário recebido: ${res.recebidosTotal} registo(s) do servidor (${res.novas} novo(s), ${res.atualizadas} atualizado(s)).`;
      atualizarStatusSyncWifiDiario(msg, 'ok');
      notificar(msg);
      return { ok: true, ...res };
    } catch (_) {
      const msg = '📡 Sem ligação ao servidor para receber o Diário.';
      atualizarStatusSyncWifiDiario(msg, 'aviso');
      notificar(msg);
      return { ok: false, recebidosTotal: 0, novas: 0, atualizadas: 0 };
    }
  }

  async function sincronizarDiarioManual() {
    const baseUrl = obterBaseUrlApiDiario();
    const enviados = registos.length;
    atualizarStatusSyncWifiDiario(`⏳ A sincronizar Diário (${enviados} local(is))...`);
    try {
      const respPost = await fetch(`${baseUrl}/api/diario`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ registos, removidos: lerRemovidosLocais() })
      });
      if (!respPost.ok) throw new Error(`HTTP ${respPost.status}`);

      const respGet = await fetch(`${baseUrl}/api/diario`, { method: 'GET', cache: 'no-store' });
      if (!respGet.ok) throw new Error(`HTTP ${respGet.status}`);
      const dados = await respGet.json();
      const res = integrarRespostaDiarioServidor(dados);

      if (window.SyncGithubNautico && typeof window.SyncGithubNautico.sincronizarAgora === 'function') {
        try {
          await window.SyncGithubNautico.sincronizarAgora({ silencioso: true });
        } catch (_) {}
      }

      const msg = `🔄 Diário sincronizado: ${enviados} enviado(s), ${res.recebidosTotal} recebido(s) (${registos.length} total).`;
      atualizarStatusSyncWifiDiario(msg, 'ok');
      notificar(msg);
      return { ok: true, enviados, recebidos: res.recebidosTotal, total: registos.length };
    } catch (_) {
      const msg = '📡 Sem ligação ao servidor para sincronizar o Diário.';
      atualizarStatusSyncWifiDiario(msg, 'aviso');
      notificar(msg);
      return { ok: false };
    }
  }

  function carregarRegistos() {
    try {
      const bruto = localStorage.getItem(CHAVE_DIARIO);
      const parsed = bruto ? JSON.parse(bruto) : [];
      registos = Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      registos = [];
    }
  }

  function guardarRegistos(opcoes = {}) {
    let gravou = true;
    try {
      localStorage.setItem(CHAVE_DIARIO, JSON.stringify(registos));
    } catch (e) {
      gravou = false;
      const ehQuota = e && (e.name === 'QuotaExceededError' || e.code === 22 || String(e.message || '').toLowerCase().includes('quota'));
      notificar(ehQuota ? '⚠️ Memória local cheia (QuotaExceededError) ao guardar o Diário.' : `⚠️ Erro ao guardar Diário: ${e?.message || e}`);
    }
    if (window.BackupNautico && typeof window.BackupNautico.agendarSilencioso === 'function') {
      window.BackupNautico.agendarSilencioso();
    }
    if (window.SyncGithubNautico && typeof window.SyncGithubNautico.notificarPontoNovoLocal === 'function') {
      window.SyncGithubNautico.notificarPontoNovoLocal();
    }
    if (opcoes.sincronizarServidor !== false) {
      enviarDiarioParaServidor();
    }
    return gravou;
  }

  function obterPosicaoGpsAtual() {
    const est = window.__vigilanteEstadoGps;
    if (est && est.posicao && Number.isFinite(est.posicao.lat) && Number.isFinite(est.posicao.lon)) {
      return { lat: est.posicao.lat, lon: est.posicao.lon, origem: 'gps' };
    }
    if (est && est.mapa && typeof est.mapa.getCenter === 'function') {
      const centro = est.mapa.getCenter();
      if (centro && Number.isFinite(centro.lat) && Number.isFinite(centro.lng)) {
        return { lat: centro.lat, lon: centro.lng, origem: 'mapa' };
      }
    }
    return null;
  }

  function preencherProfundidadePorCoordenadas(lat, lon) {
    const inpProf = document.getElementById('diarioInpProf');
    if (!inpProf || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    if (typeof window.obterProfundidadeBatimetria === 'function') {
      const bat = window.obterProfundidadeBatimetria(lat, lon);
      if (bat && Number.isFinite(bat.metros)) {
        inpProf.value = `${bat.metros} m`;
        return true;
      }
    }
    return false;
  }

  function preencherGpsEBatimetriaFormulario() {
    const pos = obterPosicaoGpsAtual();
    const inpLat = document.getElementById('diarioInpLat');
    const inpLon = document.getElementById('diarioInpLon');
    if (pos && inpLat && inpLon) {
      inpLat.value = pos.lat.toFixed(5);
      inpLon.value = pos.lon.toFixed(5);
      preencherProfundidadePorCoordenadas(pos.lat, pos.lon);
    }
    return pos;
  }

  function obterPesqueirosDisponiveis() {
    const lista = [];
    const vistos = new Set();

    // 1. Pasta de Eventos (localStorage)
    try {
      const bruto = localStorage.getItem(CHAVE_PASTA_EVENTOS);
      const eventos = bruto ? JSON.parse(bruto) : [];
      if (Array.isArray(eventos)) {
        eventos.forEach((ev) => {
          if (Number.isFinite(Number(ev.lat)) && Number.isFinite(Number(ev.lon))) {
            const nome = (ev.nome || 'Evento').trim();
            const chave = `${nome}|${Number(ev.lat).toFixed(4)}|${Number(ev.lon).toFixed(4)}`;
            if (!vistos.has(chave)) {
              vistos.add(chave);
              lista.push({
                id: ev.id || chave,
                nome,
                lat: Number(ev.lat),
                lon: Number(ev.lon),
                origem: 'Pasta de Eventos'
              });
            }
          }
        });
      }
    } catch (_) {}

    // 2. Waypoints GPX carregados no GPS
    const est = window.__vigilanteEstadoGps;
    if (est && Array.isArray(est.waypoints)) {
      est.waypoints.forEach((w) => {
        if (Number.isFinite(Number(w.lat)) && Number.isFinite(Number(w.lon))) {
          const nome = (w.nome || 'Waypoint').trim();
          const chave = `${nome}|${Number(w.lat).toFixed(4)}|${Number(w.lon).toFixed(4)}`;
          if (!vistos.has(chave)) {
            vistos.add(chave);
            lista.push({
              id: w.id || chave,
              nome,
              lat: Number(w.lat),
              lon: Number(w.lon),
              origem: 'GPX'
            });
          }
        }
      });
    }
    return lista;
  }

  // ==========================================
  // MEMÓRIA FUTURA: SAZONAL, LUNAR E AGENDADA
  // ==========================================
  function calcularSugestoesMemoriaFutura() {
    const hoje = new Date();
    const hojeStr = hoje.toISOString().slice(0, 10);
    const mesAtual = hoje.getMonth() + 1;
    const anoAtual = hoje.getFullYear();
    const luaHoje = calcularFaseLua(hojeStr).nome;

    const lembretesProximos = [];
    const sazonaisELunares = [];

    registos.forEach((r) => {
      // 1. Lembretes futuros agendados (-3 dias até +14 dias)
      if (r.lembreteData) {
        const dLemb = new Date(`${r.lembreteData}T12:00:00`);
        const diffDias = Math.round((dLemb - hoje) / 86400000);
        if (diffDias >= -3 && diffDias <= 14) {
          lembretesProximos.push({ registo: r, diffDias });
        }
      }

      // 2. Boas capturas no mesmo mês ou na mesma fase da lua
      const ehBoa = r.qualidade === 'boa' || (r.quantidade && !/^\s*0\b/.test(r.quantidade));
      if (!ehBoa) return;

      const partesData = String(r.data || '').split('-');
      const anoReg = Number(partesData[0]);
      const mesReg = Number(partesData[1]);
      const mesmoMes = mesReg === mesAtual && (anoReg !== anoAtual || r.data !== hojeStr);
      const mesmaLua = r.faseLua === luaHoje && r.data !== hojeStr;

      if (mesmoMes || mesmaLua) {
        const motivos = [];
        if (mesmoMes) motivos.push(anoReg < anoAtual ? `Mês (${mesReg}/${anoReg})` : 'Mesma época');
        if (mesmaLua) motivos.push(`${calcularFaseLua(r.data).emoji} ${luaHoje}`);
        sazonaisELunares.push({ registo: r, motivos });
      }
    });

    lembretesProximos.sort((a, b) => a.diffDias - b.diffDias);

    return {
      luaHoje: calcularFaseLua(hojeStr),
      lembretesProximos: lembretesProximos.slice(0, 4),
      sazonaisELunares: sazonaisELunares.slice(0, 5)
    };
  }

  function renderizarSugestoesMemoria() {
    const box = document.getElementById('diarioMemoriaFuturaBox');
    if (!box) return;

    const { luaHoje, lembretesProximos, sazonaisELunares } = calcularSugestoesMemoriaFutura();

    if (lembretesProximos.length === 0 && sazonaisELunares.length === 0) {
      box.innerHTML = `
        <div class="diario-memoria-vazia">
          <span>${luaHoje.emoji} Hoje: <b>${luaHoje.nome}</b></span>
          <span style="color:#94a3b8;">Sem lembretes próximos nem padrões históricos ainda. Cria registos com lembretes futuros!</span>
        </div>
      `;
      return;
    }

    let html = `<div class="diario-memoria-lua">${luaHoje.emoji} Hoje: <b>${luaHoje.nome}</b></div>`;

    if (lembretesProximos.length > 0) {
      html += `<div class="diario-memoria-sub">⏰ Lembretes Agendados:</div>`;
      lembretesProximos.forEach(({ registo, diffDias }) => {
        const quando =
          diffDias === 0 ? 'Hoje' : diffDias === 1 ? 'Amanhã' : diffDias < 0 ? `Há ${Math.abs(diffDias)}d` : `Em ${diffDias}d`;
        html += `
          <div class="diario-memoria-item lembrete" onclick="window.DiarioPesca.focarRegisto('${escaparHtml(registo.id)}')">
            <div class="diario-memoria-topo">
              <b>📍 ${escaparHtml(registo.pesqueiro || 'Local marcado')}</b>
              <span class="diario-badge-quando">${quando} (${escaparHtml(registo.lembreteData)})</span>
            </div>
            <div class="diario-memoria-txt">🔮 ${escaparHtml(registo.lembrete || 'Verificar pesqueiro')}</div>
          </div>
        `;
      });
    }

    if (sazonaisELunares.length > 0) {
      html += `<div class="diario-memoria-sub">🌕 Boas Capturas (Época / Lua):</div>`;
      sazonaisELunares.forEach(({ registo, motivos }) => {
        html += `
          <div class="diario-memoria-item" onclick="window.DiarioPesca.focarRegisto('${escaparHtml(registo.id)}')">
            <div class="diario-memoria-topo">
              <b>🐟 ${escaparHtml(registo.especie || 'Captura')} — ${escaparHtml(registo.pesqueiro || 'Sem nome')}</b>
              <span class="diario-badge-motivo">${escaparHtml(motivos.join(' · '))}</span>
            </div>
            <div class="diario-memoria-txt">
              ${escaparHtml(registo.quantidade || '')} · ${escaparHtml(registo.arte || '')} · Maré ${escaparHtml(registo.mare || '-')}
            </div>
          </div>
        `;
      });
    }

    box.innerHTML = html;
  }

  // ==========================================
  // FORMULÁRIO NOVO REGISTO / EDIÇÃO
  // ==========================================
  function atualizarFaseLuaFormulario() {
    const inpData = document.getElementById('diarioInpData');
    const lblLua = document.getElementById('diarioLblLua');
    if (!inpData || !lblLua) return;
    const lua = calcularFaseLua(inpData.value);
    lblLua.textContent = `${lua.emoji} ${lua.nome}`;
  }

  function preencherSelectPesqueiros() {
    const sel = document.getElementById('diarioSelPesqueiro');
    if (!sel) return;
    const lista = obterPesqueirosDisponiveis();
    sel.innerHTML = `<option value="">-- Usar GPS Atual ou Escrever Nome --</option>`;
    lista.forEach((p, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `${p.nome} (${p.origem})`;
      opt.dataset.lat = String(p.lat);
      opt.dataset.lon = String(p.lon);
      opt.dataset.nome = p.nome;
      sel.appendChild(opt);
    });
  }

  function obterDataHoraLocalAtual() {
    const agora = new Date();
    const ano = agora.getFullYear();
    const mes = String(agora.getMonth() + 1).padStart(2, '0');
    const dia = String(agora.getDate()).padStart(2, '0');
    const hh = String(agora.getHours()).padStart(2, '0');
    const mm = String(agora.getMinutes()).padStart(2, '0');
    return {
      data: `${ano}-${mes}-${dia}`,
      hora: `${hh}:${mm}`
    };
  }

  function preencherMeteoFormulario(dataStr, horaStr, tentarAtualizarOnline = false) {
    const statusEl = document.getElementById('diarioMeteoAutoStatus');
    const api = window.MeteorologiaMaritima;
    if (!api) {
      if (statusEl) statusEl.textContent = '🌤️ Meteo indisponível';
      return;
    }

    const meteo = typeof api.obterDadosParaDataHora === 'function'
      ? api.obterDadosParaDataHora(dataStr, horaStr)
      : api.obterDadosAtuais();

    if (!meteo) {
      if (statusEl) statusEl.textContent = '📴 Sem previsão em cache';
      return;
    }

    document.getElementById('diarioInpMare').value = meteo.mare?.chipMare || 'Enchente';
    document.getElementById('diarioInpVento').value = meteo.ventoTexto || '';
    document.getElementById('diarioInpMar').value = meteo.estadoMarDiario || 'Chão';
    document.getElementById('diarioInpAlturaVaga').value = meteo.vagaTexto || '';
    const pressaoTxt = meteo.pressaoTexto
      ? (meteo.tendenciaPressao ? `${meteo.pressaoTexto} (${meteo.tendenciaPressao})` : meteo.pressaoTexto)
      : '';
    document.getElementById('diarioInpPressao').value = pressaoTxt;
    document.getElementById('diarioInpTempAgua').value = meteo.tempAguaTexto || '';

    if (statusEl) {
      if (meteo.modo === 'online') {
        statusEl.textContent = '📡 Vento, vaga, pressão e maré preenchidos (Online)';
      } else if (meteo.modo === 'offline') {
        statusEl.textContent = '📴 Vento, vaga, pressão e maré preenchidos (Cache Offline)';
      } else {
        statusEl.textContent = '🌊 Maré de Lagos calculada offline (sem cache meteo)';
      }
    }
    atualizarEstadoBotoesRapidos();

    if (tentarAtualizarOnline && navigator.onLine && typeof api.atualizar === 'function') {
      api.atualizar(false).then(() => {
        if (!formularioAberto || idEdicao) return;
        const dAtual = document.getElementById('diarioInpData')?.value || dataStr;
        const hAtual = document.getElementById('diarioInpHora')?.value || horaStr;
        preencherMeteoFormulario(dAtual, hAtual, false);
      }).catch(() => {});
    }
  }

  // ==========================================
  // CAIXA DE PALHAÇOS (CATÁLOGO COM FOTOS)
  // ==========================================
  function carregarCaixaPalhacos() {
    try {
      const bruto = localStorage.getItem(CHAVE_CAIXA_PALHACOS);
      const parsed = bruto ? JSON.parse(bruto) : [];
      caixaPalhacos = Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      caixaPalhacos = [];
    }
  }

  function guardarCaixaPalhacos() {
    try {
      localStorage.setItem(CHAVE_CAIXA_PALHACOS, JSON.stringify(caixaPalhacos));
      return true;
    } catch (_) {
      notificar('⚠️ Memória local cheia! Apaga alguns palhaços antigos da caixa.');
      return false;
    }
  }

  function comprimirImagemPalhaco(ficheiro) {
    return new Promise((resolve, reject) => {
      if (!ficheiro) return reject(new Error('Sem ficheiro'));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Erro ao ler imagem'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Imagem inválida'));
        img.onload = () => {
          const maxLado = 320;
          let w = img.width || maxLado;
          let h = img.height || maxLado;
          if (w > maxLado || h > maxLado) {
            if (w >= h) {
              h = Math.round((h * maxLado) / w);
              w = maxLado;
            } else {
              w = Math.round((w * maxLado) / h);
              h = maxLado;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.65));
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(ficheiro);
    });
  }

  function obterCorHexPalhaco(cor) {
    const t = String(cor || '').toLowerCase();
    if (t.includes('verde')) return '#10b981';
    if (t.includes('azul')) return '#2563eb';
    if (t.includes('rosa')) return '#ec4899';
    if (t.includes('laranja')) return '#f97316';
    if (t.includes('amarel')) return '#eab308';
    if (t.includes('rox')) return '#a855f7';
    if (t.includes('fosfor')) return '#a3e635';
    if (t.includes('vermelh')) return '#ef4444';
    if (t.includes('branc')) return '#ffffff';
    return '#94a3b8';
  }

  function adicionarCorNoInputPalhaco(cor) {
    const inpPal = document.getElementById('diarioInpPalhaco');
    if (!inpPal || !cor) return;
    const atuais = inpPal.value
      .split(/\s*,\s*|\s+e\s+/i)
      .map((c) => c.trim())
      .filter(Boolean);
    if (!atuais.some((c) => c.toLowerCase() === cor.toLowerCase())) {
      atuais.push(cor);
      inpPal.value = atuais.join(', ');
    }
    const inpArte = document.getElementById('diarioInpArte');
    if (inpArte && !inpArte.value.trim()) inpArte.value = 'Toneiras/Palhaços';
    atualizarEstadoBotoesRapidos();
  }

  function renderizarListaCaixaPalhacos() {
    const lista = document.getElementById('caixaPalhacosLista');
    if (!lista) return;
    if (!caixaPalhacos.length) {
      lista.innerHTML = `<div style="font-size:11.5px;color:#94a3b8;text-align:center;padding:8px;">Ainda não tens palhaços guardados na caixa.</div>`;
      return;
    }
    lista.innerHTML = caixaPalhacos
      .map((p) => {
        const corHex = obterCorHexPalhaco(p.cor);
        return `
          <div style="position:relative;background:#0f172a;border:1px solid ${corHex};border-radius:8px;padding:4px;display:flex;flex-direction:column;align-items:center;gap:3px;">
            <img src="${p.fotoDataUrl}" alt="${escaparHtml(p.nome)}" onclick="window.DiarioPesca.abrirFotoPalhacoModal('${escaparHtml(p.id)}')" style="width:100%;height:68px;object-fit:cover;border-radius:6px;cursor:pointer;">
            <div style="font-size:10.5px;font-weight:700;color:#f8fafc;text-align:center;line-height:1.15;word-break:break-word;">${escaparHtml(p.nome)}</div>
            <span style="display:inline-flex;align-items:center;gap:3px;font-size:9.5px;color:#cbd5e1;"><span style="width:7px;height:7px;border-radius:50%;background:${corHex};display:inline-block;"></span>${escaparHtml(p.cor)}</span>
            <button type="button" onclick="window.DiarioPesca.apagarPalhacoCaixa('${escaparHtml(p.id)}')" title="Apagar da caixa" style="position:absolute;top:2px;right:2px;background:rgba(15,23,42,0.82);border:1px solid #ef4444;color:#fecaca;border-radius:6px;font-size:10px;padding:1px 4px;cursor:pointer;">🗑️</button>
          </div>
        `;
      })
      .join('');
  }

  function renderizarGridCaixaFormulario() {
    const grid = document.getElementById('diarioFormCaixaGrid');
    if (!grid) return;
    if (!caixaPalhacos.length) {
      grid.innerHTML = `<div style="font-size:11px;color:#94a3b8;">Sem fotos na Caixa — toca em <b>🧰 Minha Caixa de Palhaços</b> para adicionar.</div>`;
      return;
    }
    grid.innerHTML = caixaPalhacos
      .map((p) => {
        const ativo = palhacosIdsSelecionados.includes(p.id);
        const corHex = obterCorHexPalhaco(p.cor);
        return `
          <button type="button" class="diario-caixa-thumb-btn" data-id="${escaparHtml(p.id)}" style="background:${ativo ? 'rgba(251,191,36,0.18)' : '#0f172a'};border:${ativo ? '2px solid #fbbf24' : `1px solid ${corHex}`};border-radius:8px;padding:3px;display:flex;flex-direction:column;align-items:center;gap:2px;cursor:pointer;position:relative;">
            <img src="${p.fotoDataUrl}" alt="${escaparHtml(p.nome)}" style="width:100%;height:52px;object-fit:cover;border-radius:5px;">
            <span style="font-size:10px;font-weight:700;color:#f8fafc;line-height:1.1;text-align:center;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escaparHtml(p.nome)}</span>
            ${ativo ? `<span style="position:absolute;top:2px;right:2px;background:#fbbf24;color:#0f172a;font-size:9px;font-weight:800;border-radius:999px;padding:0 4px;">✓</span>` : ''}
          </button>
        `;
      })
      .join('');

    grid.querySelectorAll('.diario-caixa-thumb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.id;
        const idx = palhacosIdsSelecionados.indexOf(pid);
        if (idx >= 0) {
          palhacosIdsSelecionados.splice(idx, 1);
        } else {
          palhacosIdsSelecionados.push(pid);
          const item = caixaPalhacos.find((x) => x.id === pid);
          if (item?.cor) adicionarCorNoInputPalhaco(item.cor);
        }
        renderizarGridCaixaFormulario();
      });
    });
  }

  function apagarPalhacoCaixa(id) {
    caixaPalhacos = caixaPalhacos.filter((p) => p.id !== id);
    palhacosIdsSelecionados = palhacosIdsSelecionados.filter((pid) => pid !== id);
    guardarCaixaPalhacos();
    renderizarListaCaixaPalhacos();
    renderizarGridCaixaFormulario();
    renderizarLista();
    notificar('🗑️ Palhaço removido da caixa.');
  }

  function abrirFotoPalhacoModal(idOuSrc, tituloOpt = '') {
    let src = idOuSrc;
    let titulo = tituloOpt;
    const item = caixaPalhacos.find((p) => p.id === idOuSrc);
    if (item) {
      src = item.fotoDataUrl;
      titulo = `${item.nome} (${item.cor})`;
    }
    if (!src) return;
    let modal = document.getElementById('diarioModalFotoPalhaco');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'diarioModalFotoPalhaco';
      modal.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(2,6,23,0.88);display:none;align-items:center;justify-content:center;padding:16px;';
      modal.addEventListener('click', () => {
        modal.style.display = 'none';
      });
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div style="background:#0f172a;border:1px solid #38bdf8;border-radius:12px;padding:10px;max-width:360px;width:100%;text-align:center;">
        <img src="${src}" alt="${escaparHtml(titulo)}" style="max-width:100%;max-height:70vh;border-radius:8px;display:block;margin:0 auto;">
        <div style="margin-top:8px;font-size:13px;font-weight:700;color:#f8fafc;">${escaparHtml(titulo)}</div>
        <div style="margin-top:4px;font-size:11px;color:#94a3b8;">Toca em qualquer sítio para fechar</div>
      </div>
    `;
    modal.style.display = 'flex';
  }

  function exportarCaixaPalhacos() {
    if (!caixaPalhacos.length) {
      notificar('⚠️ A Caixa de Palhaços está vazia.');
      return;
    }
    descarregarFicheiro(
      'caixa_palhacos.json',
      JSON.stringify(caixaPalhacos, null, 2),
      'application/json'
    );
    notificar(`📤 Exportados ${caixaPalhacos.length} palhaço(s) da Caixa.`);
  }

  function importarCaixaPalhacos(ficheiro) {
    if (!ficheiro) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const dados = JSON.parse(String(reader.result || '[]'));
        if (!Array.isArray(dados)) throw new Error('Formato inválido');
        const idsExistentes = new Set(caixaPalhacos.map((p) => String(p.id || '')));
        let adicionados = 0;
        dados.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const nome = String(item.nome || '').trim();
          const fotoDataUrl = String(item.fotoDataUrl || '');
          if (!nome || !fotoDataUrl) return;
          const id = String(item.id || `pal_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
          if (idsExistentes.has(id)) return;
          idsExistentes.add(id);
          caixaPalhacos.push({
            id,
            nome,
            cor: String(item.cor || 'Outra').trim() || 'Outra',
            fotoDataUrl
          });
          adicionados++;
        });
        if (adicionados > 0) {
          if (guardarCaixaPalhacos()) {
            renderizarListaCaixaPalhacos();
            renderizarGridCaixaFormulario();
            renderizarLista();
          }
        }
        notificar(`📥 Importados ${adicionados} palhaço(s) para a Caixa.`);
      } catch (_) {
        notificar('⚠️ Ficheiro JSON inválido para a Caixa de Palhaços.');
      }
    };
    reader.readAsText(ficheiro);
  }

  function abrirFormularioNovo(registoExistente = null) {
    formularioAberto = true;
    idEdicao = registoExistente ? registoExistente.id : null;
    const form = document.getElementById('diarioFormBox');
    if (!form) return;
    form.style.display = 'flex';
    preencherSelectPesqueiros();

    const dtLocal = obterDataHoraLocalAtual();
    const dataDef = registoExistente?.data || dtLocal.data;
    const horaDef = registoExistente?.hora || dtLocal.hora;
    const pos = obterPosicaoGpsAtual();

    document.getElementById('diarioInpData').value = dataDef;
    document.getElementById('diarioInpHora').value = horaDef;
    document.getElementById('diarioInpPesqueiro').value = registoExistente?.pesqueiro || '';
    document.getElementById('diarioInpLat').value =
      registoExistente?.lat != null ? Number(registoExistente.lat).toFixed(5) : pos ? pos.lat.toFixed(5) : '';
    document.getElementById('diarioInpLon').value =
      registoExistente?.lon != null ? Number(registoExistente.lon).toFixed(5) : pos ? pos.lon.toFixed(5) : '';
    document.getElementById('diarioInpEspecie').value = registoExistente?.especie || '';
    document.getElementById('diarioInpQtd').value = registoExistente?.quantidade || '';
    document.getElementById('diarioInpArte').value = registoExistente?.arte || '';
    const inpToneira = document.getElementById('diarioInpToneira');
    if (inpToneira) inpToneira.value = registoExistente?.toneiraBase || TONEIRA_BASE_PADRAO;
    const inpPalhaco = document.getElementById('diarioInpPalhaco');
    if (inpPalhaco) inpPalhaco.value = registoExistente?.palhacoCor || '';
    palhacosIdsSelecionados = Array.isArray(registoExistente?.palhacoIds) ? registoExistente.palhacoIds.slice() : [];
    renderizarGridCaixaFormulario();
    document.getElementById('diarioInpProf').value = registoExistente?.profundidade || '';
    const inpCorAgua = document.getElementById('diarioInpCorAgua');
    if (inpCorAgua) inpCorAgua.value = registoExistente?.corAgua || '';
    const inpAltPesca = document.getElementById('diarioInpAlturaPesca');
    if (inpAltPesca) inpAltPesca.value = registoExistente?.alturaPesca || '';
    if (!registoExistente && pos) {
      preencherProfundidadePorCoordenadas(pos.lat, pos.lon);
    }
    document.getElementById('diarioInpQualidade').value = registoExistente?.qualidade || 'boa';
    document.getElementById('diarioInpLembrete').value = registoExistente?.lembrete || '';
    document.getElementById('diarioInpLembreteData').value = registoExistente?.lembreteData || '';

    const statusEl = document.getElementById('diarioMeteoAutoStatus');
    if (registoExistente) {
      document.getElementById('diarioInpMare').value = registoExistente.mare || 'Enchente';
      document.getElementById('diarioInpVento').value = registoExistente.vento || '';
      document.getElementById('diarioInpMar').value = registoExistente.estadoMar || 'Chão';
      document.getElementById('diarioInpAlturaVaga').value = registoExistente.alturaVaga || '';
      document.getElementById('diarioInpPressao').value = registoExistente.pressao || '';
      document.getElementById('diarioInpTempAgua').value = registoExistente.tempAgua || '';
      if (statusEl) statusEl.textContent = '✏️ A editar registo existente';
    } else {
      preencherMeteoFormulario(dataDef, horaDef, true);
    }

    atualizarEstadoBotoesRapidos();
    atualizarFaseLuaFormulario();
  }

  function fecharFormulario() {
    formularioAberto = false;
    idEdicao = null;
    const form = document.getElementById('diarioFormBox');
    if (form) form.style.display = 'none';
  }

  function atualizarEstadoBotoesRapidos() {
    const espVal = document.getElementById('diarioInpEspecie')?.value || '';
    document.querySelectorAll('.diario-chip-esp').forEach((btn) => {
      btn.classList.toggle('ativo', btn.dataset.val === espVal);
    });
    const arteVal = document.getElementById('diarioInpArte')?.value || '';
    document.querySelectorAll('.diario-chip-arte').forEach((btn) => {
      btn.classList.toggle('ativo', btn.dataset.val === arteVal);
    });
    const toneiraVal = (document.getElementById('diarioInpToneira')?.value || '').trim().toLowerCase();
    document.querySelectorAll('.diario-chip-toneira').forEach((btn) => {
      const ativo = btn.dataset.val.toLowerCase() === toneiraVal;
      btn.classList.toggle('ativo', ativo);
      btn.style.boxShadow = ativo ? '0 0 0 2px #fbbf24' : '';
    });
    const palhacoLista = (document.getElementById('diarioInpPalhaco')?.value || '')
      .split(/\s*,\s*|\s+e\s+/i)
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);
    document.querySelectorAll('.diario-chip-palhaco').forEach((btn) => {
      const ativo = palhacoLista.includes(btn.dataset.val.toLowerCase());
      btn.classList.toggle('ativo', ativo);
      btn.style.boxShadow = ativo ? '0 0 0 2px #fbbf24' : '';
    });
    const mareVal = document.getElementById('diarioInpMare')?.value || '';
    document.querySelectorAll('.diario-chip-mare').forEach((btn) => {
      btn.classList.toggle('ativo', btn.dataset.val === mareVal);
    });
  }

  function guardarFormulario() {
    const data = document.getElementById('diarioInpData').value || new Date().toISOString().slice(0, 10);
    const hora = document.getElementById('diarioInpHora').value || '12:00';
    const pesqueiro = document.getElementById('diarioInpPesqueiro').value.trim() || 'Pesqueiro no Mar';
    const lat = parseFloat(document.getElementById('diarioInpLat').value);
    const lon = parseFloat(document.getElementById('diarioInpLon').value);
    const especie = document.getElementById('diarioInpEspecie').value.trim() || 'Outros';
    const quantidade = document.getElementById('diarioInpQtd').value.trim();
    const toneiraBase = document.getElementById('diarioInpToneira')?.value.trim() || '';
    const palhacoCor = document.getElementById('diarioInpPalhaco')?.value.trim() || '';
    let arte = document.getElementById('diarioInpArte').value.trim();
    if (!arte && (palhacoCor || palhacosIdsSelecionados.length)) arte = 'Toneiras/Palhaços';
    const mare = document.getElementById('diarioInpMare').value.trim();
    const vento = document.getElementById('diarioInpVento').value.trim();
    const estadoMar = document.getElementById('diarioInpMar').value.trim();
    const alturaVaga = document.getElementById('diarioInpAlturaVaga').value.trim();
    const pressao = document.getElementById('diarioInpPressao').value.trim();
    const profundidade = document.getElementById('diarioInpProf').value.trim();
    const tempAgua = document.getElementById('diarioInpTempAgua').value.trim();
    const corAgua = document.getElementById('diarioInpCorAgua')?.value.trim() || '';
    const alturaPesca = document.getElementById('diarioInpAlturaPesca')?.value.trim() || '';
    const qualidade = document.getElementById('diarioInpQualidade').value || 'normal';
    const lembrete = document.getElementById('diarioInpLembrete').value.trim();
    const lembreteData = document.getElementById('diarioInpLembreteData').value || '';
    const lua = calcularFaseLua(data);

    const registo = {
      id: idEdicao || `diario_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      data,
      hora,
      faseLua: lua.nome,
      faseLuaEmoji: lua.emoji,
      pesqueiro,
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      especie,
      quantidade,
      arte,
      toneiraBase,
      palhacoCor,
      palhacoIds: palhacosIdsSelecionados.slice(),
      mare,
      vento,
      estadoMar,
      alturaVaga,
      pressao,
      profundidade,
      tempAgua,
      corAgua,
      alturaPesca,
      qualidade,
      lembrete,
      lembreteData,
      atualizadoEm: new Date().toISOString()
    };

    if (idEdicao) {
      const idx = registos.findIndex((r) => r.id === idEdicao);
      if (idx >= 0) registos[idx] = registo;
      else registos.unshift(registo);
    } else {
      registos.unshift(registo);
    }

    const remLocais = lerRemovidosLocais();
    if (remLocais[String(registo.id)]) {
      delete remLocais[String(registo.id)];
      guardarRemovidosLocais(remLocais);
    }

    registos.sort((a, b) => `${b.data} ${b.hora}`.localeCompare(`${a.data} ${a.hora}`));
    guardarRegistos();
    fecharFormulario();
    renderizarTudo();
    notificar('✅ Registo guardado no Diário de Pesca.');
  }

  // ==========================================
  // LISTA DE REGISTOS
  // ==========================================
  function renderizarLista() {
    const listaEl = document.getElementById('diarioListaRegistos');
    const contadorEl = document.getElementById('diarioContador');
    if (contadorEl) contadorEl.textContent = String(registos.length);
    if (!listaEl) return;

    const termo = filtroTexto.trim().toLowerCase();
    const filtrados = termo
      ? registos.filter((r) =>
          `${r.pesqueiro} ${r.especie} ${r.arte} ${r.toneiraBase || ''} ${r.palhacoCor || ''} ${r.corAgua || ''} ${r.alturaPesca || ''} ${r.lembrete} ${r.faseLua} ${r.mare} ${r.data}`
            .toLowerCase()
            .includes(termo)
        )
      : registos;

    if (filtrados.length === 0) {
      listaEl.innerHTML = `<div style="text-align:center;padding:18px;color:#94a3b8;font-size:12.5px;">Nenhum registo encontrado. Toca em "➕ Novo Registo" para começar.</div>`;
      return;
    }

    const obterEstiloCorPalhaco = (corStr) => {
      const txt = String(corStr || '').trim().toLowerCase();
      if (!txt) return null;
      if (txt.includes('verde')) return { label: corStr.trim(), borda: '#10b981', cor: '#10b981' };
      if (txt.includes('azul')) return { label: corStr.trim(), borda: '#3b82f6', cor: '#2563eb' };
      if (txt.includes('rosa')) return { label: corStr.trim(), borda: '#ec4899', cor: '#ec4899' };
      if (txt.includes('laranja')) return { label: corStr.trim(), borda: '#f97316', cor: '#f97316' };
      if (txt.includes('amarel')) return { label: corStr.trim(), borda: '#eab308', cor: '#eab308' };
      if (txt.includes('rox')) return { label: corStr.trim(), borda: '#a855f7', cor: '#a855f7' };
      if (txt.includes('fosfor')) return { label: corStr.trim(), borda: '#a3e635', cor: '#a3e635' };
      if (txt.includes('vermelh')) return { label: corStr.trim(), borda: '#ef4444', cor: '#ef4444' };
      if (txt.includes('branc')) return { label: corStr.trim(), borda: '#cbd5e1', cor: '#ffffff' };
      return { label: corStr.trim(), borda: '#94a3b8', cor: '#94a3b8' };
    };

    listaEl.innerHTML = filtrados
      .map((r) => {
        const temCoords = Number.isFinite(r.lat) && Number.isFinite(r.lon);
        const badgeQual = r.qualidade === 'boa' ? '⭐ Boa' : r.qualidade === 'fraca' ? '⚪ Fraca' : '';
        const arteLower = String(r.arte || '').toLowerCase();
        let palhacoEfetivo = (r.palhacoCor || '').trim();
        if (!palhacoEfetivo && (arteLower.includes('palhaç') || arteLower.includes('palhac'))) {
          if (arteLower.includes('verde') && arteLower.includes('azul')) palhacoEfetivo = 'Verde, Azul';
          else if (arteLower.includes('verde')) palhacoEfetivo = 'Verde';
          else if (arteLower.includes('azul')) palhacoEfetivo = 'Azul';
        }
        const coresLista = palhacoEfetivo
          ? palhacoEfetivo.split(/\s*,\s*|\s+e\s+/i).map((c) => c.trim()).filter(Boolean)
          : [];
        const estilosCores = coresLista.map(obterEstiloCorPalhaco).filter(Boolean);
        const mostrarConjunto = Boolean(estilosCores.length || (r.toneiraBase && (arteLower.includes('toneir') || arteLower.includes('palhaç') || arteLower.includes('palhac'))));
        const toneiraTxt = (r.toneiraBase || TONEIRA_BASE_PADRAO).trim();
        const toneiraTagHtml = mostrarConjunto
          ? `<span style="display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:999px;background:rgba(15,23,42,0.75);border:1px solid #f87171;font-size:10.5px;font-weight:700;color:#fff1f2;"><span style="display:inline-flex;width:14px;height:8px;border-radius:2px;overflow:hidden;border:1px solid rgba(255,255,255,0.4);"><span style="flex:1;background:#ffffff;"></span><span style="flex:1;background:#dc2626;"></span></span>Toneira: ${escaparHtml(toneiraTxt)}</span>`
          : '';
        const palhacosTagsHtml = estilosCores
          .map((est) => `<span style="display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:999px;background:rgba(15,23,42,0.75);border:1px solid ${est.borda};font-size:10.5px;font-weight:700;color:#f8fafc;"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${est.cor};border:1px solid rgba(255,255,255,0.45);"></span>Palhaço: ${escaparHtml(est.label)}</span>`)
          .join('');
        const fotosCaixaUsadas = Array.isArray(r.palhacoIds)
          ? r.palhacoIds.map((pid) => caixaPalhacos.find((p) => p.id === pid)).filter(Boolean)
          : [];
        const fotosCaixaHtml = fotosCaixaUsadas.length
          ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:5px;">${fotosCaixaUsadas.map((p) => `<button type="button" onclick="window.DiarioPesca.abrirFotoPalhacoModal('${escaparHtml(p.id)}')" title="${escaparHtml(p.nome)} (${escaparHtml(p.cor)})" style="padding:2px;background:#0f172a;border:1px solid ${obterCorHexPalhaco(p.cor)};border-radius:6px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;"><img src="${p.fotoDataUrl}" alt="${escaparHtml(p.nome)}" style="width:32px;height:32px;object-fit:cover;border-radius:4px;"><span style="font-size:10px;color:#e2e8f0;padding-right:4px;max-width:90px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escaparHtml(p.nome)}</span></button>`).join('')}</div>`
          : '';
        const bordaCard = estilosCores[0] ? estilosCores[0].borda : (mostrarConjunto ? '#f87171' : '');
        return `
          <div class="diario-card-reg"${bordaCard ? ` style="border-left:4px solid ${bordaCard};"` : ''}>
            <div class="diario-card-head">
              <div>
                <div class="diario-card-titulo">${escaparHtml(r.especie || 'Pesca')} ${r.quantidade ? `(${escaparHtml(r.quantidade)})` : ''}</div>
                <div class="diario-card-sub">📍 ${escaparHtml(r.pesqueiro)} · ${escaparHtml(r.data)} ${escaparHtml(r.hora || '')}</div>
              </div>
              <div class="diario-card-badges">
                <span style="background:rgba(251,191,36,0.16);border:1px solid #f59e0b;color:#fef3c7;padding:2px 6px;border-radius:999px;font-weight:700;">${escaparHtml(r.faseLuaEmoji || '🌙')} ${escaparHtml(r.faseLua || '')}</span>
                ${badgeQual ? `<span class="diario-badge-qual">${badgeQual}</span>` : ''}
              </div>
            </div>
            <div class="diario-card-detalhes">
              ${toneiraTagHtml}
              ${palhacosTagsHtml}
              ${r.corAgua ? `<span style="background:rgba(14,165,233,0.22);border:1px solid #38bdf8;color:#e0f2fe;padding:1px 6px;border-radius:999px;font-weight:700;">💧 ${escaparHtml(r.corAgua)}</span>` : ''}
              ${r.mare ? `<span style="background:rgba(6,182,212,0.2);border:1px solid #22d3ee;color:#cffafe;padding:1px 6px;border-radius:999px;font-weight:700;">🌊 ${escaparHtml(r.mare)}</span>` : ''}
              ${r.vento || r.estadoMar || r.alturaVaga ? `<span style="background:rgba(100,116,139,0.28);border:1px solid #94a3b8;color:#f1f5f9;padding:1px 6px;border-radius:999px;font-weight:600;">💨 ${escaparHtml([r.vento, r.estadoMar, r.alturaVaga].filter(Boolean).join(' · '))}</span>` : ''}
              ${r.alturaPesca ? `<span style="background:rgba(168,85,247,0.2);border:1px solid #c084fc;color:#f3e8ff;padding:1px 6px;border-radius:999px;font-weight:600;">🎯 ${escaparHtml(r.alturaPesca)}</span>` : ''}
              ${r.arte ? `<span>🎣 ${escaparHtml(r.arte)}</span>` : ''}
              ${r.profundidade ? `<span>📏 ${escaparHtml(r.profundidade)}</span>` : ''}
              ${r.tempAgua ? `<span>🌡️ ${escaparHtml(r.tempAgua)}</span>` : ''}
            </div>
            ${fotosCaixaHtml}
            ${
              r.lembrete || r.lembreteData
                ? `<div class="diario-card-lembrete">🔮 ${escaparHtml(r.lembrete || 'Lembrete')} ${r.lembreteData ? `<b>(${escaparHtml(r.lembreteData)})</b>` : ''}</div>`
                : ''
            }
            <div class="diario-card-acoes">
              ${temCoords ? `<button type="button" onclick="window.DiarioPesca.focarRegisto('${escaparHtml(r.id)}')">🗺️ Mapa</button>` : ''}
              <button type="button" onclick="window.DiarioPesca.editarRegisto('${escaparHtml(r.id)}')">✏️ Editar</button>
              <button type="button" class="btn-apagar" onclick="window.DiarioPesca.apagarRegisto('${escaparHtml(r.id)}')">🗑️</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderizarTudo() {
    renderizarSugestoesMemoria();
    renderizarLista();
  }

  // ==========================================
  // MEMÓRIA POR LOCAL (PROXIMIDADE < 250m & CLIQUE EM WAYPOINT)
  // ==========================================
  function verificarProximidadeEmbarcacao() {
    const pos = obterPosicaoGpsAtual();
    if (!pos || registos.length === 0) return;

    let maisProximo = null;
    let menorDist = Infinity;

    registos.forEach((r) => {
      if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) return;
      const dist = calcularDistanciaMetros(pos.lat, pos.lon, r.lat, r.lon);
      if (dist <= RAIO_PROXIMIDADE_M && dist < menorDist) {
        menorDist = dist;
        maisProximo = r;
      }
    });

    if (!maisProximo) return;
    const chave = `${maisProximo.pesqueiro}|${maisProximo.lat.toFixed(3)}|${maisProximo.lon.toFixed(3)}`;
    const agora = Date.now();
    if (ultimoAvisoPorLocal[chave] && agora - ultimoAvisoPorLocal[chave] < COOLDOWN_PROXIMIDADE_MS) {
      return;
    }

    ultimoAvisoPorLocal[chave] = agora;
    ultimaChaveProximidadeAtiva = chave;
    mostrarAvisoProximidade(maisProximo, Math.round(menorDist));
  }

  function mostrarAvisoProximidade(registo, distanciaM) {
    const aviso = document.getElementById('diarioAvisoProximidade');
    if (!aviso) return;
    const distTxt = Number.isFinite(distanciaM) ? ` (${distanciaM}m)` : '';
    aviso.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
        <div>
          <div style="font-weight:700;color:#fbbf24;font-size:12.5px;">📓 Memória do Pesqueiro: ${escaparHtml(registo.pesqueiro)}${distTxt}</div>
          <div style="font-size:11.5px;color:#e2e8f0;margin-top:2px;">
            Último: <b>${escaparHtml(registo.especie)}</b> ${registo.quantidade ? `(${escaparHtml(registo.quantidade)})` : ''} · ${escaparHtml(registo.arte || '-')} · ${escaparHtml(registo.data)}
          </div>
          ${registo.lembrete ? `<div style="font-size:11.5px;color:#7dd3fc;margin-top:2px;">🔮 ${escaparHtml(registo.lembrete)}</div>` : ''}
        </div>
        <button type="button" onclick="document.getElementById('diarioAvisoProximidade').style.display='none'" style="background:none;border:none;color:#94a3b8;font-size:14px;cursor:pointer;padding:2px 4px;">✕</button>
      </div>
    `;
    aviso.style.display = 'block';
  }

  function ligarHookMapaWaypoints(tentativas = 0) {
    const mapa = window.mapaGpsNautico;
    if (!mapa || typeof mapa.on !== 'function') {
      if (tentativas < 25) setTimeout(() => ligarHookMapaWaypoints(tentativas + 1), 400);
      return;
    }
    mapa.on('popupopen', (ev) => {
      try {
        const ll = ev.popup && ev.popup.getLatLng ? ev.popup.getLatLng() : null;
        if (!ll) return;
        const correspondentes = registos.filter(
          (r) =>
            Number.isFinite(r.lat) &&
            Number.isFinite(r.lon) &&
            calcularDistanciaMetros(ll.lat, ll.lng, r.lat, r.lon) <= RAIO_PROXIMIDADE_M
        );
        if (correspondentes.length > 0) {
          mostrarAvisoProximidade(correspondentes[0], null);
        }
      } catch (_) {}
    });
  }

  // ==========================================
  // EXPORTAÇÃO (JSON / CSV) E IMPORTAÇÃO
  // ==========================================
  function descarregarFicheiro(nome, conteudo, mime) {
    try {
      const blob = new Blob([conteudo], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = nome;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try {
          if (a.parentNode) a.parentNode.removeChild(a);
        } catch (_) {}
        URL.revokeObjectURL(url);
      }, 4000);
      return true;
    } catch (e) {
      return false;
    }
  }

  function exportarJson() {
    const dataHoje = new Date().toISOString().slice(0, 10);
    descarregarFicheiro(
      `diario_pesca_${dataHoje}.json`,
      JSON.stringify(registos, null, 2),
      'application/json;charset=utf-8'
    );
    notificar('💾 Diário exportado em JSON.');
  }

  function escaparCsv(val) {
    const s = String(val ?? '').replace(/"/g, '""');
    return `"${s}"`;
  }

  function exportarCsv() {
    const cabecalho = [
      'Data',
      'Hora',
      'Fase da Lua',
      'Pesqueiro',
      'Latitude',
      'Longitude',
      'Especie',
      'Quantidade/Peso',
      'Arte/Isco',
      'Mare',
      'Vento',
      'Estado do Mar',
      'Profundidade',
      'Temp. Agua',
      'Qualidade',
      'Lembrete Futuro',
      'Data Lembrete'
    ];
    const linhas = [cabecalho.map(escaparCsv).join(';')];
    registos.forEach((r) => {
      linhas.push(
        [
          r.data,
          r.hora,
          r.faseLua,
          r.pesqueiro,
          r.lat ?? '',
          r.lon ?? '',
          r.especie,
          r.quantidade,
          r.arte,
          r.mare,
          r.vento,
          r.estadoMar,
          r.profundidade,
          r.tempAgua,
          r.qualidade,
          r.lembrete,
          r.lembreteData
        ]
          .map(escaparCsv)
          .join(';')
      );
    });
    const dataHoje = new Date().toISOString().slice(0, 10);
    descarregarFicheiro(
      `diario_pesca_${dataHoje}.csv`,
      '\uFEFF' + linhas.join('\r\n'),
      'text/csv;charset=utf-8'
    );
    notificar('📊 Diário exportado para Excel (CSV).');
  }

  function importarJson(ficheiro) {
    if (!ficheiro) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const dados = JSON.parse(String(reader.result || '[]'));
        if (!Array.isArray(dados)) throw new Error('Formato inválido');
        const idsExistentes = new Set(registos.map((r) => r.id));
        let adicionados = 0;
        dados.forEach((item) => {
          if (item && typeof item === 'object') {
            const id = item.id || `diario_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            if (!idsExistentes.has(id)) {
              idsExistentes.add(id);
              registos.push({ ...item, id });
              adicionados++;
            }
          }
        });
        registos.sort((a, b) => `${b.data || ''} ${b.hora || ''}`.localeCompare(`${a.data || ''} ${a.hora || ''}`));
        guardarRegistos();
        renderizarTudo();
        notificar(`📂 Importados ${adicionados} registos para o Diário.`);
      } catch (_) {
        notificar('⚠️ Ficheiro JSON inválido para o Diário.');
      }
    };
    reader.readAsText(ficheiro);
  }

  function mostrarAvisoBackupTudo(msg, tipo = 'ok') {
    const el = document.getElementById('diarioStatusBackupTudo');
    if (el) {
      el.textContent = msg;
      el.style.display = 'block';
      el.style.borderColor = tipo === 'erro' ? '#ef4444' : '#34d399';
      el.style.color = tipo === 'erro' ? '#fecaca' : '#d1fae5';
      el.style.background = tipo === 'erro' ? 'rgba(127,29,29,0.45)' : 'rgba(6,78,59,0.45)';
    }
    notificar(msg);
  }

  function exportarTudoDiarioECaixa() {
    try {
      const pacote = {
        versao: 1,
        exportadoEm: new Date().toISOString(),
        diario: registos,
        caixaPalhacos
      };
      const ok = descarregarFicheiro(
        'diario_e_caixa_pesca.json',
        JSON.stringify(pacote, null, 2),
        'application/json;charset=utf-8'
      );
      if (!ok) {
        const errMsg = '⚠️ Não foi possível iniciar o download de diario_e_caixa_pesca.json neste navegador.';
        mostrarAvisoBackupTudo(errMsg, 'erro');
        if (typeof alert === 'function') alert(errMsg);
        return;
      }
      const msg = `📤 Exportado Tudo: ${registos.length} registo(s) do Diário e ${caixaPalhacos.length} palhaço(s) da Caixa (diario_e_caixa_pesca.json).`;
      mostrarAvisoBackupTudo(msg, 'ok');
      if (typeof alert === 'function') alert(msg);
    } catch (e) {
      const errMsg = `⚠️ Erro ao exportar tudo: ${e?.message || e}`;
      mostrarAvisoBackupTudo(errMsg, 'erro');
      if (typeof alert === 'function') alert(errMsg);
    }
  }

  function importarTudoDiarioECaixa(ficheiro) {
    if (!ficheiro) return;
    const reader = new FileReader();
    reader.onerror = () => {
      const errMsg = '⚠️ Não foi possível ler o ficheiro selecionado.';
      mostrarAvisoBackupTudo(errMsg, 'erro');
      if (typeof alert === 'function') alert(errMsg);
    };
    reader.onload = () => {
      try {
        const dados = JSON.parse(String(reader.result || '{}'));
        const ehArray = Array.isArray(dados);
        const listaDiario = Array.isArray(dados?.diario)
          ? dados.diario
          : Array.isArray(dados?.registos)
            ? dados.registos
            : ehArray
              ? dados.filter((it) => it && typeof it === 'object' && !(typeof it.fotoDataUrl === 'string' && typeof it.nome === 'string' && !it.pesqueiro && !it.data))
              : [];
        const listaCaixa = Array.isArray(dados?.caixaPalhacos)
          ? dados.caixaPalhacos
          : Array.isArray(dados?.caixa)
            ? dados.caixa
            : ehArray
              ? dados.filter((it) => it && typeof it === 'object' && typeof it.fotoDataUrl === 'string' && typeof it.nome === 'string' && !it.pesqueiro && !it.data)
              : [];

        if (!Array.isArray(dados) && !Array.isArray(dados?.diario) && !Array.isArray(dados?.registos) && !Array.isArray(dados?.caixaPalhacos) && !Array.isArray(dados?.caixa)) {
          throw new Error('Formato inválido: o ficheiro não contém dados do Diário nem da Caixa.');
        }

        const copiaDiario = registos.slice();
        const idsDiario = new Set(copiaDiario.map((r) => String(r.id || '')));
        let addDiario = 0;
        listaDiario.forEach((item) => {
          if (item && typeof item === 'object') {
            const id = String(item.id || `diario_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
            if (!idsDiario.has(id)) {
              idsDiario.add(id);
              copiaDiario.push({ ...item, id });
              addDiario++;
            }
          }
        });

        const copiaCaixa = caixaPalhacos.slice();
        const idsCaixa = new Set(copiaCaixa.map((p) => String(p.id || '')));
        let addCaixa = 0;
        listaCaixa.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const nome = String(item.nome || '').trim();
          const fotoDataUrl = String(item.fotoDataUrl || '');
          if (!nome || !fotoDataUrl) return;
          const id = String(item.id || `pal_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
          if (!idsCaixa.has(id)) {
            idsCaixa.add(id);
            copiaCaixa.push({
              id,
              nome,
              cor: String(item.cor || 'Outra').trim() || 'Outra',
              fotoDataUrl
            });
            addCaixa++;
          }
        });

        if (addDiario > 0) {
          copiaDiario.sort((a, b) => `${b.data || ''} ${b.hora || ''}`.localeCompare(`${a.data || ''} ${a.hora || ''}`));
          registos = copiaDiario;
          if (!guardarRegistos()) {
            throw new Error('Memória local cheia (QuotaExceededError) ao guardar registos do Diário.');
          }
        }
        if (addCaixa > 0) {
          caixaPalhacos = copiaCaixa;
          if (!guardarCaixaPalhacos()) {
            throw new Error('Memória local cheia (QuotaExceededError) ao guardar fotos da Caixa de Palhaços.');
          }
        }

        renderizarTudo();
        renderizarListaCaixaPalhacos();
        renderizarGridCaixaFormulario();
        const msg = `📥 Importação concluída: ${addDiario} registo(s) novo(s) no Diário e ${addCaixa} palhaço(s) novo(s) na Caixa.`;
        mostrarAvisoBackupTudo(msg, 'ok');
        if (typeof alert === 'function') alert(msg);
      } catch (e) {
        const errMsg = `⚠️ Erro ao importar tudo: ${e?.message || 'Ficheiro JSON inválido.'}`;
        mostrarAvisoBackupTudo(errMsg, 'erro');
        if (typeof alert === 'function') alert(errMsg);
      }
    };
    reader.readAsText(ficheiro);
  }

  // ==========================================
  // INTERFACE E EVENTOS
  // ==========================================
  function construirPainelHtml() {
    if (document.getElementById('diarioPescaPainel')) return;

    const avisoEl = document.createElement('div');
    avisoEl.id = 'diarioAvisoProximidade';
    avisoEl.className = 'diario-aviso-proximidade';
    avisoEl.style.display = 'none';
    document.getElementById('app-container')?.appendChild(avisoEl);

    const painel = document.createElement('aside');
    painel.id = 'diarioPescaPainel';
    painel.className = 'diario-pesca-painel';
    painel.style.display = 'none';
    painel.innerHTML = `
      <div class="diario-header">
        <div class="diario-header-titulo">📓 Diário de Pesca (<span id="diarioContador">0</span>)</div>
        <div style="display:flex;gap:6px;align-items:center;">
          <button type="button" id="btnDiarioAbrirIa" class="diario-btn-ia" title="Abrir Agente IA de Pesca">🤖 IA Pesca</button>
          <button type="button" id="btnFecharDiario" class="diario-btn-fechar">✖</button>
        </div>
      </div>

      <div class="diario-body">
        <!-- Memória Sazonal e Lunar -->
        <div class="diario-memoria-box">
          <div class="diario-sec-titulo">🔮 Sugestões da Memória Futura</div>
          <div id="diarioMemoriaFuturaBox"></div>
        </div>

        <!-- Barra de Ações -->
        <div class="diario-acoes-topo" style="flex-wrap:wrap;">
          <button type="button" id="btnNovoRegistoDiario" class="diario-btn-primario">➕ Novo Registo</button>
          <button type="button" id="btnAbrirCaixaPalhacos" class="diario-btn-mini" style="padding:8px 10px;border-radius:8px;font-weight:700;background:#1e293b;border:1px solid #38bdf8;color:#e0f2fe;" title="Gerir Caixa de Palhaços">🧰 Minha Caixa de Palhaços</button>
          <button type="button" id="btnExportarTudoDiarioCaixa" class="diario-btn-mini" style="padding:7px 9px;border-radius:8px;font-weight:700;" title="Exportar Diário e Caixa num único JSON">📤 Exportar Tudo (Diário + Caixa)</button>
          <button type="button" id="btnImportarTudoDiarioCaixa" class="diario-btn-mini" style="padding:7px 9px;border-radius:8px;font-weight:700;" title="Importar Diário e Caixa de um único JSON">📥 Importar Tudo</button>
          <input type="file" id="inpImportarTudoDiarioCaixa" accept=".json,application/json" style="position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;">
          <input type="text" id="diarioPesquisa" class="diario-input-pesquisa" placeholder="🔍 Filtrar espécie, local, lua...">
        </div>
        <div id="diarioStatusBackupTudo" style="display:none;font-size:11.5px;font-weight:600;padding:6px 8px;border-radius:8px;border:1px solid #34d399;margin-top:2px;"></div>

        <!-- Caixa de Palhaços (Catálogo Pessoal com Fotos) -->
        <div id="diarioCaixaPalhacosBox" class="diario-form" style="display:none;border-color:#38bdf8;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <b style="font-size:12.5px;color:#e0f2fe;">🧰 Minha Caixa de Palhaços</b>
            <button type="button" id="btnFecharCaixaPalhacos" class="diario-btn-mini">✖</button>
          </div>
          <div class="diario-form-grid2">
            <div>
              <label>Foto (câmara ou galeria)</label>
              <input type="file" id="caixaInpFoto" accept="image/*" style="font-size:11px;color:#cbd5e1;">
            </div>
            <div style="display:flex;align-items:center;justify-content:center;">
              <img id="caixaPreviewFoto" src="" alt="Pré-visualização" style="display:none;width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid #38bdf8;">
            </div>
          </div>
          <div class="diario-form-grid2">
            <div>
              <label>Nome curto</label>
              <input type="text" id="caixaInpNome" placeholder="Ex: Verde barriga branca">
            </div>
            <div>
              <label>Cor principal</label>
              <select id="caixaInpCor">
                <option value="Verde">Verde</option>
                <option value="Azul">Azul</option>
                <option value="Rosa">Rosa</option>
                <option value="Laranja">Laranja</option>
                <option value="Amarelo">Amarelo</option>
                <option value="Outra">Outra</option>
              </select>
            </div>
          </div>
          <input type="text" id="caixaInpCorOutra" placeholder="Escreve a outra cor (ex: Roxo, Branco)..." style="display:none;">
          <button type="button" id="btnAdicionarPalhacoCaixa" class="diario-btn-guardar">➕ Guardar na Caixa</button>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" id="btnExportarCaixaPalhacos" class="diario-btn-mini" style="flex:1;padding:6px 8px;">📤 Exportar Caixa</button>
            <button type="button" id="btnImportarCaixaPalhacos" class="diario-btn-mini" style="flex:1;padding:6px 8px;">📥 Importar Caixa</button>
            <input type="file" id="inpImportarCaixaPalhacos" accept=".json,application/json" style="display:none;">
          </div>
          <div id="caixaPalhacosLista" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:4px;"></div>
        </div>

        <!-- Formulário Novo Registo (Recolhido por defeito) -->
        <div id="diarioFormBox" class="diario-form" style="display:none;">
          <div class="diario-form-grid2">
            <div>
              <label>Data</label>
              <input type="date" id="diarioInpData">
            </div>
            <div>
              <label>Hora</label>
              <input type="time" id="diarioInpHora">
            </div>
          </div>
          <div class="diario-lua-pill">Fase da Lua: <b id="diarioLblLua">🌙 --</b></div>
          <div id="diarioMeteoAutoBar" class="diario-meteo-auto-bar">
            <span id="diarioMeteoAutoStatus">🌤️ Preenchimento automático</span>
            <button type="button" id="btnDiarioAtualizarMeteo" class="diario-btn-mini" title="Atualizar vento, vaga, pressão e maré para esta data/hora">🔄 Meteo</button>
          </div>

          <div>
            <label>Escolher Pesqueiro (Pasta de Eventos / GPX)</label>
            <select id="diarioSelPesqueiro"></select>
          </div>
          <div>
            <label>Nome do Pesqueiro / Local</label>
            <input type="text" id="diarioInpPesqueiro" placeholder="Ex: Cabeço da Rocha, Pedra Alta...">
          </div>
          <div class="diario-form-grid2">
            <div>
              <label>Latitude</label>
              <input type="number" step="0.00001" id="diarioInpLat" placeholder="37.11050">
            </div>
            <div>
              <label>Longitude</label>
              <input type="number" step="0.00001" id="diarioInpLon" placeholder="-8.56800">
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:flex-end;margin-top:-2px;">
            <button type="button" id="btnAtualizarGpsBatimetria" style="padding:6px 10px;border:1px solid #38bdf8;border-radius:7px;background:#0c4a6e;color:#e0f2fe;font-size:11.5px;font-weight:700;cursor:pointer;">📍 Atualizar GPS, Batimetria e Meteo</button>
          </div>

          <div>
            <label>Espécie / Captura</label>
            <div class="diario-chips">
              ${ESPECIES_RAPIDAS.map((e) => `<button type="button" class="diario-chip diario-chip-esp" data-val="${e}">${e}</button>`).join('')}
            </div>
            <div class="diario-form-grid2" style="margin-top:6px;">
              <input type="text" id="diarioInpEspecie" placeholder="Espécie...">
              <input type="text" id="diarioInpQtd" placeholder="Qtd / Peso (ex: 8 / 2.5kg)">
            </div>
          </div>

          <div>
            <label>Arte / Isco Utilizado</label>
            <div class="diario-chips">
              ${ARTES_RAPIDAS.map((a) => `<button type="button" class="diario-chip diario-chip-arte" data-val="${a}">${a}</button>`).join('')}
            </div>
            <input type="text" id="diarioInpArte" placeholder="Arte ou isco..." style="margin-top:6px;">
          </div>

          <div style="background:rgba(15,23,42,0.55);border:1px solid #334155;border-radius:8px;padding:8px;">
            <label style="margin-bottom:4px;display:block;">Conjunto Lula — Toneira (base) + Palhaço (por cima)</label>
            <div style="margin-bottom:6px;">
              <div style="font-size:11px;color:#cbd5e1;margin-bottom:3px;">Toneira (base):</div>
              <div class="diario-chips" style="margin-bottom:4px;">
                <button type="button" class="diario-chip diario-chip-toneira" data-val="${TONEIRA_BASE_PADRAO}" style="display:inline-flex;align-items:center;gap:5px;background:linear-gradient(90deg, rgba(248,250,252,0.22) 0%, rgba(220,38,38,0.35) 100%);border:1.5px solid #f87171;color:#fff1f2;"><span style="display:inline-flex;width:16px;height:9px;border-radius:2px;overflow:hidden;border:1px solid rgba(255,255,255,0.45);"><span style="flex:1;background:#ffffff;"></span><span style="flex:1;background:#dc2626;"></span></span>${TONEIRA_BASE_PADRAO}</button>
              </div>
              <input type="text" id="diarioInpToneira" value="${TONEIRA_BASE_PADRAO}" placeholder="Toneira base (ex: Branca e Vermelha)">
            </div>
            <div>
              <div style="font-size:11px;color:#cbd5e1;margin-bottom:3px;">Palhaço(s) (por cima — podes escolher vários):</div>
              <div class="diario-chips" style="margin-bottom:4px;">
                ${PALHACOS_CORES_RAPIDAS.map((c) => `<button type="button" class="diario-chip diario-chip-palhaco" data-val="${c.valor}" style="display:inline-flex;align-items:center;gap:5px;background:${c.fundo};border:1.5px solid ${c.borda};color:${c.texto};"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${c.cor};border:1px solid rgba(255,255,255,0.5);"></span>${c.valor}</button>`).join('')}
              </div>
              <input type="text" id="diarioInpPalhaco" placeholder="Outras cores separadas por vírgula (ex: Roxo, Branco, Fosforescente)...">
              <div style="margin-top:6px;">
                <div style="font-size:11px;color:#cbd5e1;margin-bottom:4px;">Da minha Caixa de Palhaços (toca para selecionar):</div>
                <div id="diarioFormCaixaGrid" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;"></div>
              </div>
            </div>
          </div>

          <div>
            <label>Maré</label>
            <div class="diario-chips">
              ${MARES_RAPIDAS.map((m) => `<button type="button" class="diario-chip diario-chip-mare" data-val="${m}">${m}</button>`).join('')}
            </div>
            <input type="hidden" id="diarioInpMare" value="Enchente">
          </div>

          <div class="diario-form-grid3">
            <div>
              <label>Vento</label>
              <input type="text" id="diarioInpVento" placeholder="NW 10 nós">
            </div>
            <div>
              <label>Estado do Mar</label>
              <select id="diarioInpMar">
                ${ESTADOS_MAR.map((m) => `<option value="${m}">${m}</option>`).join('')}
              </select>
            </div>
            <div>
              <label>Resultado</label>
              <select id="diarioInpQualidade">
                <option value="boa">⭐ Boa</option>
                <option value="normal">👍 Normal</option>
                <option value="fraca">⚪ Fraca</option>
              </select>
            </div>
          </div>

          <div class="diario-form-grid2">
            <div>
              <label>Altura da Vaga</label>
              <input type="text" id="diarioInpAlturaVaga" placeholder="Ex: 0.8 m (7s)">
            </div>
            <div>
              <label>Pressão (hPa)</label>
              <input type="text" id="diarioInpPressao" placeholder="Ex: 1018 hPa">
            </div>
          </div>

          <div class="diario-form-grid2">
            <div>
              <label>Profundidade (Sonda)</label>
              <input type="text" id="diarioInpProf" placeholder="Ex: 18 braças / 32m">
            </div>
            <div>
              <label>Temp. da Água</label>
              <input type="text" id="diarioInpTempAgua" placeholder="Ex: 18.5 °C">
            </div>
          </div>

          <div class="diario-form-grid2">
            <div>
              <label>💧 Cor da Água</label>
              <select id="diarioInpCorAgua">
                <option value="">Não registada</option>
                ${CORES_AGUA.map((c) => `<option value="${c}">${c}</option>`).join('')}
              </select>
            </div>
            <div>
              <label>🎯 Profundidade / Altura</label>
              <input type="text" id="diarioInpAlturaPesca" list="diarioListaAlturasPesca" placeholder="Ex: Fundo, Meia-água, Superfície">
              <datalist id="diarioListaAlturasPesca">
                ${ALTURAS_PESCA.map((a) => `<option value="${a}">`).join('')}
              </datalist>
            </div>
          </div>

          <div class="diario-lembrete-box">
            <label>🔮 Lembrete / Memória Futura</label>
            <input type="text" id="diarioInpLembrete" placeholder="Ex: Voltar na próxima lua cheia, testar ao lusco-fusco">
            <div style="display:flex;align-items:center;gap:8px;margin-top:6px;">
              <span style="font-size:11px;color:#93c5fd;white-space:nowrap;">Avisar em:</span>
              <input type="date" id="diarioInpLembreteData" style="flex:1;">
            </div>
          </div>

          <div style="display:flex;gap:8px;margin-top:4px;">
            <button type="button" id="btnGuardarRegistoDiario" class="diario-btn-guardar">💾 Guardar Registo</button>
            <button type="button" id="btnCancelarFormDiario" class="diario-btn-sec">Cancelar</button>
          </div>
        </div>

        <!-- Lista de Registos -->
        <div id="diarioListaRegistos" class="diario-lista"></div>
      </div>

      <!-- Rodapé Backup JSON / CSV -->
      <div class="diario-footer">
        <button type="button" id="btnExportarDiarioJson">💾 Exportar (JSON)</button>
        <button type="button" id="btnExportarDiarioCsv">📊 Excel (CSV)</button>
        <button type="button" id="btnImportarDiarioJson">📂 Importar</button>
        <input type="file" id="inpImportarDiarioJson" accept=".json,application/json" style="position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;">
      </div>
      <div class="diario-footer-pc">
        <button type="button" id="btnEnviarDiarioManual" class="btn-pc-save">📤 Enviar Diário</button>
        <button type="button" id="btnReceberDiarioManual" class="btn-pc-restore">📥 Receber Diário</button>
        <button type="button" id="btnSincronizarDiarioManual" class="btn-pc-restore">🔄 Sincronizar Diário</button>
      </div>
      <div class="diario-footer-pc">
        <button type="button" id="btnBackupDiarioPc" class="btn-pc-save">☁️ Guardar Backup no PC</button>
        <button type="button" id="btnRestaurarDiarioPc" class="btn-pc-restore">📥 Restaurar do PC</button>
      </div>
    `;

    document.getElementById('app-container')?.appendChild(painel);

    // Ligar eventos
    document.getElementById('btnFecharDiario').addEventListener('click', () => alternarPainel(false));
    document.getElementById('btnDiarioAbrirIa').addEventListener('click', () => {
      alternarPainel(false);
      if (window.AgentePescaUI && typeof window.AgentePescaUI.alternarPainel === 'function') {
        window.AgentePescaUI.alternarPainel(true);
      }
    });
    document.getElementById('btnAbrirCaixaPalhacos')?.addEventListener('click', () => {
      const box = document.getElementById('diarioCaixaPalhacosBox');
      if (!box) return;
      const abrir = box.style.display === 'none';
      box.style.display = abrir ? 'flex' : 'none';
      if (abrir) renderizarListaCaixaPalhacos();
    });
    document.getElementById('btnFecharCaixaPalhacos')?.addEventListener('click', () => {
      const box = document.getElementById('diarioCaixaPalhacosBox');
      if (box) box.style.display = 'none';
    });
    document.getElementById('caixaInpCor')?.addEventListener('change', (e) => {
      const outra = document.getElementById('caixaInpCorOutra');
      if (outra) outra.style.display = e.target.value === 'Outra' ? 'block' : 'none';
    });
    document.getElementById('caixaInpFoto')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const prev = document.getElementById('caixaPreviewFoto');
      if (!file) {
        fotoPendenteCaixaDataUrl = '';
        if (prev) prev.style.display = 'none';
        return;
      }
      try {
        fotoPendenteCaixaDataUrl = await comprimirImagemPalhaco(file);
        if (prev) {
          prev.src = fotoPendenteCaixaDataUrl;
          prev.style.display = 'block';
        }
      } catch (_) {
        fotoPendenteCaixaDataUrl = '';
        notificar('⚠️ Não foi possível processar a imagem.');
      }
    });
    document.getElementById('btnAdicionarPalhacoCaixa')?.addEventListener('click', () => {
      const nome = document.getElementById('caixaInpNome')?.value.trim() || '';
      const corSel = document.getElementById('caixaInpCor')?.value || 'Verde';
      const corOutra = document.getElementById('caixaInpCorOutra')?.value.trim() || '';
      const cor = corSel === 'Outra' ? (corOutra || 'Outra') : corSel;
      if (!fotoPendenteCaixaDataUrl) {
        notificar('📸 Escolhe ou tira uma foto do palhaço primeiro.');
        return;
      }
      if (!nome) {
        notificar('✏️ Escreve um nome curto para este palhaço.');
        return;
      }
      const novo = {
        id: `pal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        nome,
        cor,
        fotoDataUrl: fotoPendenteCaixaDataUrl
      };
      caixaPalhacos.unshift(novo);
      if (guardarCaixaPalhacos()) {
        fotoPendenteCaixaDataUrl = '';
        const inpFoto = document.getElementById('caixaInpFoto');
        if (inpFoto) inpFoto.value = '';
        const prev = document.getElementById('caixaPreviewFoto');
        if (prev) prev.style.display = 'none';
        const inpNome = document.getElementById('caixaInpNome');
        if (inpNome) inpNome.value = '';
        const inpOutra = document.getElementById('caixaInpCorOutra');
        if (inpOutra) inpOutra.value = '';
        renderizarListaCaixaPalhacos();
        renderizarGridCaixaFormulario();
        notificar(`🧰 "${nome}" guardado na Caixa de Palhaços!`);
      } else {
        caixaPalhacos.shift();
      }
    });
    document.getElementById('btnExportarCaixaPalhacos')?.addEventListener('click', exportarCaixaPalhacos);
    document.getElementById('btnImportarCaixaPalhacos')?.addEventListener('click', () => {
      document.getElementById('inpImportarCaixaPalhacos')?.click();
    });
    document.getElementById('inpImportarCaixaPalhacos')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) importarCaixaPalhacos(file);
      e.target.value = '';
    });

    document.getElementById('btnExportarTudoDiarioCaixa')?.addEventListener('click', exportarTudoDiarioECaixa);
    document.getElementById('btnImportarTudoDiarioCaixa')?.addEventListener('click', () => {
      document.getElementById('inpImportarTudoDiarioCaixa')?.click();
    });
    document.getElementById('inpImportarTudoDiarioCaixa')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) importarTudoDiarioECaixa(file);
      e.target.value = '';
    });

    document.getElementById('btnNovoRegistoDiario').addEventListener('click', () => {
      if (formularioAberto && !idEdicao) fecharFormulario();
      else abrirFormularioNovo(null);
    });
    document.getElementById('btnCancelarFormDiario').addEventListener('click', fecharFormulario);
    document.getElementById('btnGuardarRegistoDiario').addEventListener('click', guardarFormulario);
    document.getElementById('diarioInpData').addEventListener('change', () => {
      atualizarFaseLuaFormulario();
      if (!idEdicao) {
        preencherMeteoFormulario(
          document.getElementById('diarioInpData').value,
          document.getElementById('diarioInpHora').value
        );
      }
    });
    document.getElementById('diarioInpHora').addEventListener('change', () => {
      if (!idEdicao) {
        preencherMeteoFormulario(
          document.getElementById('diarioInpData').value,
          document.getElementById('diarioInpHora').value
        );
      }
    });
    document.getElementById('btnDiarioAtualizarMeteo')?.addEventListener('click', () => {
      preencherMeteoFormulario(
        document.getElementById('diarioInpData').value,
        document.getElementById('diarioInpHora').value
      );
      notificar('🌤️ Condições meteorológicas e maré atualizadas no formulário.');
    });
    document.getElementById('diarioPesquisa').addEventListener('input', (e) => {
      filtroTexto = e.target.value || '';
      renderizarLista();
    });

    document.getElementById('diarioSelPesqueiro').addEventListener('change', (e) => {
      const opt = e.target.selectedOptions[0];
      if (!opt || !opt.value) return;
      const lat = Number(opt.dataset.lat);
      const lon = Number(opt.dataset.lon);
      document.getElementById('diarioInpPesqueiro').value = opt.dataset.nome || '';
      document.getElementById('diarioInpLat').value = lat.toFixed(5);
      document.getElementById('diarioInpLon').value = lon.toFixed(5);
      if (!idEdicao) {
        preencherProfundidadePorCoordenadas(lat, lon);
      }
    });

    const btnAtGpsBat = document.getElementById('btnAtualizarGpsBatimetria');
    if (btnAtGpsBat) {
      btnAtGpsBat.addEventListener('click', () => {
        const dtLocal = obterDataHoraLocalAtual();
        const inpData = document.getElementById('diarioInpData');
        const inpHora = document.getElementById('diarioInpHora');
        if (inpData) inpData.value = dtLocal.data;
        if (inpHora) inpHora.value = dtLocal.hora;

        const pos = preencherGpsEBatimetriaFormulario();
        preencherMeteoFormulario(dtLocal.data, dtLocal.hora, true);
        atualizarFaseLuaFormulario();

        const statusEl = document.getElementById('diarioMeteoAutoStatus');
        if (statusEl) {
          if (pos) {
            const profVal = document.getElementById('diarioInpProf')?.value || '';
            const origTxt = pos.origem === 'gps' ? 'GPS atual' : 'centro do mapa';
            statusEl.textContent = profVal
              ? `📍 Dados atualizados (${origTxt}, ${profVal} e Meteo/Maré)`
              : `📍 Dados atualizados (${origTxt} e Meteo/Maré)`;
          } else {
            statusEl.textContent = '⚠️ Sem posição GPS ou mapa disponível (Meteo/Maré atualizados)';
          }
        }
      });
    }

    document.querySelectorAll('.diario-chip-esp').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('diarioInpEspecie').value = btn.dataset.val;
        atualizarEstadoBotoesRapidos();
      });
    });
    document.querySelectorAll('.diario-chip-arte').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('diarioInpArte').value = btn.dataset.val;
        atualizarEstadoBotoesRapidos();
      });
    });
    document.querySelectorAll('.diario-chip-toneira').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById('diarioInpToneira');
        if (inp) inp.value = btn.dataset.val;
        atualizarEstadoBotoesRapidos();
      });
    });
    document.querySelectorAll('.diario-chip-palhaco').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inpPal = document.getElementById('diarioInpPalhaco');
        if (inpPal) {
          const valBtn = btn.dataset.val;
          const atuais = inpPal.value
            .split(/\s*,\s*|\s+e\s+/i)
            .map((c) => c.trim())
            .filter(Boolean);
          const idx = atuais.findIndex((c) => c.toLowerCase() === valBtn.toLowerCase());
          if (idx >= 0) {
            atuais.splice(idx, 1);
          } else {
            atuais.push(valBtn);
          }
          inpPal.value = atuais.join(', ');
        }
        const inpArte = document.getElementById('diarioInpArte');
        if (inpArte && !inpArte.value.trim() && inpPal?.value.trim()) inpArte.value = 'Toneiras/Palhaços';
        atualizarEstadoBotoesRapidos();
      });
    });
    document.getElementById('diarioInpToneira')?.addEventListener('input', atualizarEstadoBotoesRapidos);
    document.getElementById('diarioInpPalhaco')?.addEventListener('input', atualizarEstadoBotoesRapidos);
    document.querySelectorAll('.diario-chip-mare').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('diarioInpMare').value = btn.dataset.val;
        atualizarEstadoBotoesRapidos();
      });
    });

    document.getElementById('btnExportarDiarioJson').addEventListener('click', exportarTudoDiarioECaixa);
    document.getElementById('btnExportarDiarioCsv').addEventListener('click', exportarCsv);
    document.getElementById('btnImportarDiarioJson').addEventListener('click', () => {
      document.getElementById('inpImportarDiarioJson').click();
    });
    document.getElementById('inpImportarDiarioJson').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) importarTudoDiarioECaixa(file);
      e.target.value = '';
    });
    document.getElementById('btnBackupDiarioPc').addEventListener('click', () => {
      if (window.BackupNautico) window.BackupNautico.guardarManual();
    });
    document.getElementById('btnRestaurarDiarioPc').addEventListener('click', () => {
      if (window.BackupNautico) window.BackupNautico.restaurarManual();
    });
    document.getElementById('btnEnviarDiarioManual').addEventListener('click', enviarDiarioManual);
    document.getElementById('btnReceberDiarioManual').addEventListener('click', receberDiarioManual);
    document.getElementById('btnSincronizarDiarioManual').addEventListener('click', sincronizarDiarioManual);
  }

  function alternarPainel(forcarEstado) {
    const painel = document.getElementById('diarioPescaPainel');
    if (!painel) return;
    const abrir = typeof forcarEstado === 'boolean' ? forcarEstado : painel.style.display === 'none';

    if (abrir) {
      if (typeof window.alternarPastaEventos === 'function') window.alternarPastaEventos(false);
      if (window.AgentePescaUI && typeof window.AgentePescaUI.alternarPainel === 'function') {
        window.AgentePescaUI.alternarPainel(false);
      }
      renderizarTudo();
      painel.style.display = 'flex';
    } else {
      painel.style.display = 'none';
    }
  }

  function focarRegisto(id) {
    const r = registos.find((x) => x.id === id);
    if (!r) return;
    if (Number.isFinite(r.lat) && Number.isFinite(r.lon) && window.mapaGpsNautico) {
      if (typeof window.alternarModoGps === 'function') window.alternarModoGps('nautico');
      window.mapaGpsNautico.setView([r.lat, r.lon], Math.max(window.mapaGpsNautico.getZoom(), 14));
      alternarPainel(false);
      notificar(`📍 ${r.pesqueiro} (${r.especie})`);
    } else {
      notificar(`📓 ${r.pesqueiro}: ${r.lembrete || r.especie}`);
    }
  }

  function editarRegisto(id) {
    const r = registos.find((x) => x.id === id);
    if (r) abrirFormularioNovo(r);
  }

  function apagarRegisto(id) {
    const remLocais = lerRemovidosLocais();
    remLocais[String(id)] = new Date().toISOString();
    guardarRemovidosLocais(remLocais);
    registos = registos.filter((r) => r.id !== id);
    guardarRegistos();
    renderizarTudo();
    notificar('🗑️ Registo removido do Diário.');
  }

  function obterContextoResumido(maxRegistos = 15) {
    const hojeStr = new Date().toISOString().slice(0, 10);
    const lua = calcularFaseLua(hojeStr);
    const pos = obterPosicaoGpsAtual();
    const est = window.__vigilanteEstadoGps;
    const alvo = est && est.waypointAtivo ? { nome: est.waypointAtivo.nome, lat: est.waypointAtivo.lat, lon: est.waypointAtivo.lon } : null;

    return {
      dataHoje: hojeStr,
      faseLuaAtual: `${lua.emoji} ${lua.nome}`,
      posicaoAtual: pos,
      pesqueiroSelecionado: alvo,
      totalRegistosDiario: registos.length,
      ultimosRegistos: registos.slice(0, maxRegistos).map((r) => ({
        data: r.data,
        hora: r.hora,
        faseLua: r.faseLua,
        pesqueiro: r.pesqueiro,
        lat: r.lat,
        lon: r.lon,
        especie: r.especie,
        quantidade: r.quantidade,
        arte: r.arte,
        toneiraBase: r.toneiraBase || '',
        palhacoCor: r.palhacoCor || '',
        mare: r.mare,
        vento: r.vento,
        estadoMar: r.estadoMar,
        alturaVaga: r.alturaVaga || '',
        profundidade: r.profundidade,
        tempAgua: r.tempAgua,
        corAgua: r.corAgua || '',
        alturaPesca: r.alturaPesca || '',
        qualidade: r.qualidade,
        lembrete: r.lembrete,
        lembreteData: r.lembreteData
      }))
    };
  }

  function inicializar() {
    carregarRegistos();
    carregarCaixaPalhacos();
    construirPainelHtml();
    renderizarTudo();
    ligarHookMapaWaypoints();
    setInterval(verificarProximidadeEmbarcacao, 5000);
    setTimeout(verificarProximidadeEmbarcacao, 2500);
    if (servidorDiarioDisponivel()) {
      setTimeout(verificarNovidadesServidor, 1500);
      setInterval(verificarNovidadesServidor, INTERVALO_SYNC_SERVIDOR_MS);
    }
  }

  window.DiarioPesca = {
    alternarPainel,
    abrirNovoComPesqueiro: (nome, lat, lon) => {
      alternarPainel(true);
      abrirFormularioNovo(null);
      const inpNome = document.getElementById('diarioInpPesqueiro');
      const inpLat = document.getElementById('diarioInpLat');
      const inpLon = document.getElementById('diarioInpLon');
      if (inpNome) inpNome.value = nome || '';
      if (inpLat && Number.isFinite(Number(lat))) inpLat.value = Number(lat).toFixed(5);
      if (inpLon && Number.isFinite(Number(lon))) inpLon.value = Number(lon).toFixed(5);
    },
    recarregarLocal: () => {
      carregarRegistos();
      renderizarTudo();
    },
    obterRegistos: () => registos.slice(),
    calcularFaseLua,
    calcularDistanciaMetros,
    obterContextoResumido,
    focarRegisto,
    editarRegisto,
    apagarRegisto,
    apagarPalhacoCaixa,
    abrirFotoPalhacoModal,
    exportarCaixaPalhacos,
    importarCaixaPalhacos,
    exportarTudoDiarioECaixa,
    importarTudoDiarioECaixa,
    exportarJson,
    exportarCsv,
    enviarDiarioManual,
    receberDiarioManual,
    sincronizarDiarioManual
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inicializar);
  } else {
    inicializar();
  }
})();
