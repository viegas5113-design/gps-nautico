/**
 * GPS LMGV — Módulo Core Nacional
 * - Ecrã de Privacidade, Aviso Legal e Período de Experiência (30 dias)
 * - Ativação Offline por Código
 * - Botão "Dar Opinião" (E-mail e WhatsApp)
 * - Seletor de Camadas Nacional (Continente, Madeira, Açores) + EMODnet Batimetria + OpenSeaMap
 * - Descarregador de Zona Offline (~15 MN) para Cache do Service Worker
 */
(() => {
  'use strict';

  const KEY_PRIMEIRA_ABERTURA = 'gps_lmgv_primeira_abertura_v1';
  const KEY_TERMOS_ACEITES = 'gps_lmgv_termos_aceites_v1';
  const KEY_LICENCA_ATIVA = 'gps_lmgv_licenca_ativa_v1';
  const KEY_BATIMETRIA_OPACIDADE = 'gps_lmgv_batimetria_opacidade_v1';
  const KEY_CARTAS_IMPORTADAS = 'gps_lmgv_cartas_importadas_v1';
  const IDB_CARTAS_NAME = 'gps_lmgv_cartas_db';
  const IDB_CARTAS_STORE = 'cartas';
  const TILE_CACHE_NAME = 'gps-nautico-tiles-v1';
  const DIAS_TRIAL = 30;

  let downloadCancelado = false;
  let downloadEmCurso = false;

  const REGIOES_PORTUGAL = {
    continente: { nome: '🇵🇹 Continente', lat: 39.35, lon: -9.40, zoom: 7 },
    algarve: { nome: '🌊 Algarve', lat: 37.05, lon: -8.35, zoom: 10 },
    lisboa: { nome: '🌊 Lisboa / Centro', lat: 38.68, lon: -9.42, zoom: 10 },
    norte: { nome: '🌊 Norte', lat: 41.15, lon: -8.75, zoom: 10 },
    madeira: { nome: '🏝️ Madeira', lat: 32.72, lon: -16.95, zoom: 10 },
    acores: { nome: '🏝️ Açores', lat: 38.55, lon: -28.00, zoom: 8 }
  };

  function notificar(msg, duracao = 3000) {
    const toast = document.getElementById('toastNotificacao');
    if (toast) {
      toast.textContent = msg;
      toast.classList.add('visivel');
      clearTimeout(window.__toastLmgvTimer);
      window.__toastLmgvTimer = setTimeout(() => toast.classList.remove('visivel'), duracao);
    }
  }

  // ==========================================
  // 1. CONTADOR DE 30 DIAS & ATIVAÇÃO OFFLINE
  // ==========================================
  function garantirDataPrimeiraAbertura() {
    let ts = Number(localStorage.getItem(KEY_PRIMEIRA_ABERTURA));
    if (!Number.isFinite(ts) || ts <= 0) {
      ts = Date.now();
      try {
        localStorage.setItem(KEY_PRIMEIRA_ABERTURA, String(ts));
      } catch (_) {}
    }
    return ts;
  }

  function validarCodigoAtivacao(codigoRaw) {
    const codigo = String(codigoRaw || '').trim().toUpperCase();
    if (!codigo) return false;
    if (codigo === 'LMGV-2026-PRO' || codigo === 'LMGV-PORTUGAL' || codigo === 'LMGV-2026-TEST') {
      return true;
    }
    // Formato LMGV-XXXX-YYYY onde soma simples de verificação bate certo
    const m = /^LMGV-([A-Z0-9]{4})-([A-Z0-9]{4})$/.exec(codigo);
    if (!m) return false;
    let soma = 0;
    for (const ch of m[1]) soma += ch.charCodeAt(0);
    const esperado = ((soma % 90) + 10).toString();
    return m[2].endsWith(esperado);
  }

  function obterEstadoLicenca() {
    return {
      inicioTs: Date.now(),
      ativada: true,
      codigo: 'INDEPENDENTE',
      diasPassados: 0,
      diasRestantes: 9999,
      expirado: false
    };
  }

  function atualizarBadgeLicenca() {
    const info = obterEstadoLicenca();
    const badge = document.getElementById('lmgvTrialBadge');
    const txt = document.getElementById('lmgvTrialBadgeTxt');
    if (badge && txt) {
      if (info.ativada) {
        txt.textContent = '✅ Versão Ativa';
        badge.style.borderColor = '#10b981';
        badge.style.color = '#6ee7b7';
      } else if (info.expirado) {
        txt.textContent = '🔒 Teste Terminado';
        badge.style.borderColor = '#ef4444';
        badge.style.color = '#fca5a5';
      } else {
        txt.textContent = `🎁 ${info.diasRestantes}d grátis`;
        badge.style.borderColor = '#38bdf8';
        badge.style.color = '#7dd3fc';
      }
    }

    const statusModal = document.getElementById('lmgvLicencaStatusTexto');
    if (statusModal) {
      if (info.ativada) {
        statusModal.innerHTML = `<span style="color:#10b981;font-weight:700;">✅ Aplicação Ativada</span> (Código: <code>${info.codigo}</code>). Todas as funcionalidades desbloqueadas.`;
      } else if (info.expirado) {
        statusModal.innerHTML = `<span style="color:#f87171;font-weight:700;">🔒 Período experimental de 30 dias terminado.</span><br>O GPS, velocidade, visualização e exportação das suas marcas continuam ativos. Insira um código para criar novas marcas e usar camadas avançadas.`;
      } else {
        statusModal.innerHTML = `<span style="color:#38bdf8;font-weight:700;">🎁 Período Experimental Ativo:</span> Restam <b>${info.diasRestantes} dias</b> de acesso completo gratuito.`;
      }
    }
  }

  function verificarBloqueioTrial() {
    return true;
  }

  function abrirModalLicenca(mensagemExtra) {
    atualizarBadgeLicenca();
    const aviso = document.getElementById('lmgvLicencaAvisoExtra');
    if (aviso) {
      if (mensagemExtra) {
        aviso.textContent = mensagemExtra;
        aviso.style.display = 'block';
      } else {
        aviso.style.display = 'none';
      }
    }
    const modal = document.getElementById('lmgvLicencaModal');
    if (modal) modal.style.display = 'flex';
  }

  function fecharModalLicenca() {
    const modal = document.getElementById('lmgvLicencaModal');
    if (modal) modal.style.display = 'none';
  }

  function tentarAtivarCodigo() {
    const inp = document.getElementById('lmgvInputCodigoAtivacao');
    const val = inp ? inp.value.trim().toUpperCase() : '';
    if (!validarCodigoAtivacao(val)) {
      notificar('⚠️ Código inválido. Verifica o código e tenta novamente.');
      return;
    }
    try {
      localStorage.setItem(KEY_LICENCA_ATIVA, val);
    } catch (_) {}
    atualizarBadgeLicenca();
    fecharModalLicenca();
    notificar('✅ GPS LMGV ativado com sucesso! Todas as funções desbloqueadas.', 4000);
  }

  // ==========================================
  // 2. ECRÃ DE PRIVACIDADE & AVISO LEGAL (1ª ABERTURA)
  // ==========================================
  function verificarBoasVindas() {
    garantirDataPrimeiraAbertura();
    const aceite = localStorage.getItem(KEY_TERMOS_ACEITES);
    if (aceite === '1') return;

    const modal = document.getElementById('lmgvBoasVindasModal');
    if (modal) {
      modal.style.display = 'flex';
    }
  }

  function aceitarBoasVindas() {
    try {
      localStorage.setItem(KEY_TERMOS_ACEITES, '1');
    } catch (_) {}
    const modal = document.getElementById('lmgvBoasVindasModal');
    if (modal) modal.style.display = 'none';
    atualizarBadgeLicenca();
    notificar('⚓ Bem-vindo ao GPS LMGV! Boa navegação.', 3000);
  }

  // ==========================================
  // 3. DAR OPINIÃO (E-MAIL & WHATSAPP)
  // ==========================================
  function abrirModalOpiniao() {
    const modal = document.getElementById('lmgvOpiniaoModal');
    if (modal) modal.style.display = 'flex';
  }

  function fecharModalOpiniao() {
    const modal = document.getElementById('lmgvOpiniaoModal');
    if (modal) modal.style.display = 'none';
  }

  function construirTextoOpiniao() {
    const catEl = document.getElementById('lmgvOpiniaoCategoria');
    const txtEl = document.getElementById('lmgvOpiniaoTexto');
    const cat = catEl ? catEl.value : 'Geral';
    const texto = txtEl ? txtEl.value.trim() : '';
    if (!texto) {
      notificar('✏️ Escreve a tua sugestão ou comentário primeiro.');
      if (txtEl) txtEl.focus();
      return null;
    }
    return `Opinião GPS LMGV (${cat}):\n\n${texto}\n\n---\nEnviado da app GPS LMGV`;
  }

  function enviarOpiniaoEmail() {
    const corpo = construirTextoOpiniao();
    if (!corpo) return;
    const assunto = encodeURIComponent('Opinião / Sugestão — GPS LMGV');
    const body = encodeURIComponent(corpo);
    window.location.href = `mailto:?subject=${assunto}&body=${body}`;
    notificar('📧 A abrir aplicação de e-mail...', 2500);
  }

  function copiarOpiniaoWhatsapp() {
    const corpo = construirTextoOpiniao();
    if (!corpo) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(corpo).then(() => {
        notificar('📋 Texto copiado! Podes colar no WhatsApp.', 3500);
      }).catch(() => {
        fallbackCopiar(corpo);
      });
    } else {
      fallbackCopiar(corpo);
    }
  }

  function abrirWhatsappOpiniao() {
    const corpo = construirTextoOpiniao();
    if (!corpo) return;
    const url = `https://wa.me/?text=${encodeURIComponent(corpo)}`;
    window.open(url, '_blank', 'noopener');
  }

  function fallbackCopiar(texto) {
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      notificar('📋 Texto copiado para o WhatsApp!', 3500);
    } catch (_) {
      notificar('⚠️ Não foi possível copiar automaticamente.');
    }
    document.body.removeChild(ta);
  }

  // ==========================================
  // 4. SELETOR DE CAMADAS, TRANSPARÊNCIA E ZONAS PORTUGAL
  // ==========================================
  function alternarPainelCamadas(forcar) {
    const painel = document.getElementById('lmgvCamadasPainel');
    if (!painel) return;
    const abrir = typeof forcar === 'boolean' ? forcar : painel.style.display === 'none';
    painel.style.display = abrir ? 'flex' : 'none';
  }

  function irParaRegiaoPortugal(chave) {
    const reg = REGIOES_PORTUGAL[chave];
    const mapa = window.mapaGpsNautico;
    if (!reg || !mapa) return;
    if (typeof window.setModoSeguir === 'function') {
      window.setModoSeguir(false);
    } else if (window.__vigilanteEstadoGps) {
      window.__vigilanteEstadoGps.modoSeguir = false;
    }
    mapa.setView([reg.lat, reg.lon], reg.zoom, { animate: true });
    notificar(`📍 Mapa centrado em ${reg.nome}`, 2200);
  }

  function selecionarCamadaBase(tipo) {
    const camadas = window.__lmgvCamadas;
    const mapa = window.mapaGpsNautico;
    if (!camadas || !mapa) return;

    if ((tipo === 'satelite' || tipo === 'escuro' || tipo === 'oceano') && !verificarBloqueioTrial('As camadas avançadas requerem ativação após os 30 dias.')) {
      // Repor radio OSM
      const radioOsm = document.querySelector('input[name="lmgvBaseLayer"][value="terrestre"]');
      if (radioOsm) radioOsm.checked = true;
      return;
    }

    ['terrestre', 'oceano', 'satelite', 'escuro'].forEach((k) => {
      if (camadas[k] && mapa.hasLayer(camadas[k])) {
        mapa.removeLayer(camadas[k]);
      }
    });
    if (camadas[tipo]) {
      camadas[tipo].addTo(mapa);
      camadas.baseAtiva = tipo;
    }
  }

  function alternarCamadaOverlay(chave, ativo) {
    const camadas = window.__lmgvCamadas;
    const mapa = window.mapaGpsNautico;
    if (!camadas || !mapa || !camadas[chave]) return;

    if ((chave === 'batimetria' || chave === 'isobatas' || chave === 'isobatasLocais') && ativo && !verificarBloqueioTrial('As camadas batimétricas requerem ativação após os 30 dias.')) {
      const chkId = chave === 'isobatas' ? 'chkLmgvIsobatas' : (chave === 'isobatasLocais' ? 'chkLmgvIsobatasLocais' : 'chkLmgvBatimetria');
      const chk = document.getElementById(chkId);
      if (chk) chk.checked = false;
      return;
    }

    if (ativo) {
      if (!mapa.hasLayer(camadas[chave])) camadas[chave].addTo(mapa);
    } else {
      if (mapa.hasLayer(camadas[chave])) mapa.removeLayer(camadas[chave]);
    }
  }

  function atualizarOpacidadeBatimetria(valorPct) {
    const pct = Math.max(0, Math.min(100, Number(valorPct) || 0));
    const lbl = document.getElementById('lmgvBatimetriaOpacidadeLbl');
    if (lbl) lbl.textContent = `${pct}%`;
    const camadas = window.__lmgvCamadas;
    if (camadas && camadas.batimetria) {
      camadas.batimetria.setOpacity(pct / 100);
    }
    if (camadas && camadas.isobatas) {
      camadas.isobatas.setOpacity(pct > 0 ? Math.min(1, (pct / 100) + 0.2) : 0);
    }
    if (camadas && camadas.geojsonIsobatasLocais) {
      camadas.geojsonIsobatasLocais.setStyle({ opacity: pct > 0 ? Math.min(1, (pct / 100) + 0.25) : 0 });
    }
    try {
      localStorage.setItem(KEY_BATIMETRIA_OPACIDADE, String(pct));
    } catch (_) {}
  }

  // ==========================================
  // 5. GUARDAR ZONA OFFLINE (~15 MILHAS NÁUTICAS)
  // ==========================================
  function lon2tile(lon, zoom) {
    return Math.floor(((lon + 180) / 360) * Math.pow(2, zoom));
  }

  function lat2tile(lat, zoom) {
    const rad = (lat * Math.PI) / 180;
    return Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * Math.pow(2, zoom)
    );
  }

  function tile2bbox3857(x, y, z) {
    const R = 20037508.342789244;
    const n = Math.pow(2, z);
    const tileSize = (2 * R) / n;
    const minx = -R + x * tileSize;
    const maxx = -R + (x + 1) * tileSize;
    const maxy = R - y * tileSize;
    const miny = R - (y + 1) * tileSize;
    return `${minx.toFixed(4)},${miny.toFixed(4)},${maxx.toFixed(4)},${maxy.toFixed(4)}`;
  }

  function gerarListaMosaicosZona(centroLat, centroLon) {
    // 15 milhas náuticas ≈ 27.78 km ≈ 0.25° latitude
    const deltaLat = 0.25;
    const cosLat = Math.max(0.3, Math.cos((centroLat * Math.PI) / 180));
    const deltaLon = 0.25 / cosLat;

    const latMin = centroLat - deltaLat;
    const latMax = centroLat + deltaLat;
    const lonMin = centroLon - deltaLon;
    const lonMax = centroLon + deltaLon;

    const camadas = window.__lmgvCamadas || {};
    const baseAtiva = camadas.baseAtiva || 'terrestre';

    let templateBase = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    if (baseAtiva === 'oceano') {
      templateBase = 'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}';
    } else if (baseAtiva === 'satelite') {
      templateBase = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
    } else if (baseAtiva === 'escuro') {
      templateBase = 'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png';
    }

    const chkBat = document.getElementById('chkLmgvBatimetria');
    const chkIso = document.getElementById('chkLmgvIsobatas');
    const chkSea = document.getElementById('chkLmgvOpenSeaMap');
    const incluirBatimetria = !chkBat || chkBat.checked;
    const incluirIsobatas = !chkIso || chkIso.checked;
    const incluirOpenSeaMap = !chkSea || chkSea.checked;

    const zooms = [9, 10, 11, 12, 13];
    const urls = [];

    for (const z of zooms) {
      const xMin = lon2tile(lonMin, z);
      const xMax = lon2tile(lonMax, z);
      const yMin = lat2tile(latMax, z);
      const yMax = lat2tile(latMin, z);

      for (let x = xMin; x <= xMax; x++) {
        for (let y = yMin; y <= yMax; y++) {
          if (urls.length >= 1400) break;
          urls.push(templateBase.replace('{z}', z).replace('{x}', x).replace('{y}', y));
          if (incluirOpenSeaMap) {
            urls.push(`https://tiles.openseamap.org/seamark/${z}/${x}/${y}.png`);
          }
          if (incluirBatimetria && z <= 12) {
            urls.push(`https://tiles.emodnet-bathymetry.eu/2020/baselayer/web_mercator/${z}/${x}/${y}.png`);
          }
          if (incluirIsobatas && z <= 12) {
            const bbox = tile2bbox3857(x, y, z);
            urls.push(`https://ows.emodnet-bathymetry.eu/wms?SERVICE=WMS&REQUEST=GetMap&LAYERS=emodnet%3Acontours&STYLES=&FORMAT=image%2Fpng&TRANSPARENT=true&VERSION=1.3.0&WIDTH=256&HEIGHT=256&CRS=EPSG%3A3857&BBOX=${bbox}`);
          }
        }
        if (urls.length >= 1400) break;
      }
    }

    return urls;
  }

  async function iniciarDownloadZonaOffline() {
    if (!verificarBloqueioTrial('Guardar zonas offline requer ativação após o período experimental de 30 dias.')) {
      return;
    }
    if (downloadEmCurso) {
      notificar('⏳ Já existe uma descarga offline em curso.');
      return;
    }
    if (!('caches' in window)) {
      notificar('⚠️ Este navegador não suporta Cache Offline.');
      return;
    }
    if (!navigator.onLine) {
      notificar('📡 Sem ligação à internet para descarregar novos mosaicos.');
      return;
    }

    const mapa = window.mapaGpsNautico;
    if (!mapa) return;
    const centro = mapa.getCenter();
    const urls = gerarListaMosaicosZona(centro.lat, centro.lng);
    if (urls.length === 0) return;

    downloadEmCurso = true;
    downloadCancelado = false;

    const boxProgresso = document.getElementById('lmgvOfflineProgressoBox');
    const barra = document.getElementById('lmgvOfflineBarra');
    const texto = document.getElementById('lmgvOfflineProgressoTxt');
    const btnIniciar = document.getElementById('btnLmgvGuardarOffline');

    if (boxProgresso) boxProgresso.style.display = 'block';
    if (btnIniciar) btnIniciar.disabled = true;

    let concluidos = 0;
    let guardados = 0;
    const total = urls.length;
    const cache = await caches.open(TILE_CACHE_NAME);

    const atualizarUI = () => {
      const pct = Math.round((concluidos / total) * 100);
      if (barra) barra.style.width = `${pct}%`;
      if (texto) texto.textContent = `A guardar zona (~15 MN): ${concluidos}/${total} (${pct}%)`;
    };
    atualizarUI();

    const CONCORRENCIA = 6;
    let indice = 0;

    async function worker() {
      while (indice < total && !downloadCancelado) {
        const i = indice++;
        const url = urls[i];
        try {
          const jaExiste = await cache.match(url);
          if (!jaExiste) {
            const resp = await fetch(url, { mode: 'cors' }).catch(() => null);
            if (resp && resp.ok) {
              await cache.put(url, resp);
              guardados++;
            }
          } else {
            guardados++;
          }
        } catch (_) {}
        concluidos++;
        if (concluidos % 5 === 0 || concluidos === total) {
          atualizarUI();
        }
      }
    }

    const workers = [];
    for (let w = 0; w < CONCORRENCIA; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    downloadEmCurso = false;
    if (btnIniciar) btnIniciar.disabled = false;

    if (downloadCancelado) {
      if (texto) texto.textContent = `Download cancelado (${guardados} mosaicos guardados).`;
      notificar('⏹️ Descarga offline cancelada.', 2500);
    } else {
      if (texto) texto.textContent = `✅ Zona pronta offline (${guardados} mosaicos guardados)!`;
      notificar(`✅ Zona offline guardada (${guardados} mosaicos para ~15 MN)!`, 4000);
    }
  }

  function cancelarDownloadZonaOffline() {
    downloadCancelado = true;
  }

  // ==========================================
  // 6. IMPORTAÇÃO DE CARTAS NÁUTICAS (.mbtiles, .geojson, .gpx, .kml, XYZ/TMS)
  // ==========================================
  let cartasImportadas = [];
  const camadasCartasAtivas = new Map();

  function abrirIdbCartas() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB não suportado'));
        return;
      }
      const req = indexedDB.open(IDB_CARTAS_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_CARTAS_STORE)) {
          db.createObjectStore(IDB_CARTAS_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function guardarDadosCartaIdb(id, dados) {
    const db = await abrirIdbCartas();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_CARTAS_STORE, 'readwrite');
      tx.objectStore(IDB_CARTAS_STORE).put(dados, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function lerDadosCartaIdb(id) {
    const db = await abrirIdbCartas();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_CARTAS_STORE, 'readonly');
      const req = tx.objectStore(IDB_CARTAS_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function apagarDadosCartaIdb(id) {
    try {
      const db = await abrirIdbCartas();
      return new Promise((resolve) => {
        const tx = db.transaction(IDB_CARTAS_STORE, 'readwrite');
        tx.objectStore(IDB_CARTAS_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch (_) {}
  }

  function guardarListaCartasLocal() {
    try {
      localStorage.setItem(KEY_CARTAS_IMPORTADAS, JSON.stringify(cartasImportadas));
    } catch (_) {}
  }

  function carregarListaCartasLocal() {
    try {
      const raw = localStorage.getItem(KEY_CARTAS_IMPORTADAS);
      const arr = raw ? JSON.parse(raw) : [];
      cartasImportadas = Array.isArray(arr) ? arr : [];
    } catch (_) {
      cartasImportadas = [];
    }
  }

  // Leitor SQLite3 B-tree puro para ficheiros .mbtiles (sem dependências externas)
  function lerVarintSqlite(bytes, offset) {
    let val = 0;
    let i = 0;
    for (; i < 8; i++) {
      const b = bytes[offset + i];
      val = val * 128 + (b & 0x7f);
      if ((b & 0x80) === 0) return { valor: val, bytes: i + 1 };
    }
    val = val * 256 + bytes[offset + 8];
    return { valor: val, bytes: 9 };
  }

  function lerInteiroBE(bytes, offset, tamanho) {
    let v = 0;
    for (let i = 0; i < tamanho; i++) {
      v = v * 256 + bytes[offset + i];
    }
    return v;
  }

  function lerRegistoSqlite(bytes, cellOffset, payloadLen) {
    const hdrSize = lerVarintSqlite(bytes, cellOffset);
    const tipos = [];
    let posHdr = cellOffset + hdrSize.bytes;
    const fimHdr = cellOffset + hdrSize.valor;
    while (posHdr < fimHdr) {
      const st = lerVarintSqlite(bytes, posHdr);
      tipos.push(st.valor);
      posHdr += st.bytes;
    }
    let posData = fimHdr;
    const cols = [];
    const decoder = new TextDecoder('utf-8');
    for (const st of tipos) {
      if (st === 0) {
        cols.push(null);
      } else if (st === 1) {
        cols.push((bytes[posData] << 24) >> 24);
        posData += 1;
      } else if (st === 2) {
        const v = (bytes[posData] << 8) | bytes[posData + 1];
        cols.push((v << 16) >> 16);
        posData += 2;
      } else if (st === 3) {
        let v = (bytes[posData] << 16) | (bytes[posData + 1] << 8) | bytes[posData + 2];
        if (v & 0x800000) v -= 0x1000000;
        cols.push(v);
        posData += 3;
      } else if (st === 4) {
        const v = (bytes[posData] << 24) | (bytes[posData + 1] << 16) | (bytes[posData + 2] << 8) | bytes[posData + 3];
        cols.push(v);
        posData += 4;
      } else if (st === 5) {
        cols.push(lerInteiroBE(bytes, posData, 6));
        posData += 6;
      } else if (st === 6) {
        cols.push(lerInteiroBE(bytes, posData, 8));
        posData += 8;
      } else if (st === 7) {
        const dv = new DataView(bytes.buffer, bytes.byteOffset + posData, 8);
        cols.push(dv.getFloat64(0, false));
        posData += 8;
      } else if (st === 8) {
        cols.push(0);
      } else if (st === 9) {
        cols.push(1);
      } else if (st >= 12 && st % 2 === 0) {
        const len = (st - 12) / 2;
        cols.push(bytes.slice(posData, posData + len));
        posData += len;
      } else if (st >= 13 && st % 2 === 1) {
        const len = (st - 13) / 2;
        cols.push(decoder.decode(bytes.subarray(posData, posData + len)));
        posData += len;
      }
    }
    return cols;
  }

  function lerTabelaSqlite(bytes, pageSize, rootPage, onRow) {
    const visitar = (pageNum) => {
      if (!pageNum || pageNum < 1) return;
      const pageStart = (pageNum - 1) * pageSize;
      const hdrOffset = pageNum === 1 ? pageStart + 100 : pageStart;
      const pageType = bytes[hdrOffset];
      const numCells = (bytes[hdrOffset + 3] << 8) | bytes[hdrOffset + 4];
      const ptrArrayOffset = hdrOffset + (pageType === 0x05 ? 12 : 8);

      if (pageType === 0x05) {
        for (let i = 0; i < numCells; i++) {
          const cellOff = pageStart + ((bytes[ptrArrayOffset + i * 2] << 8) | bytes[ptrArrayOffset + i * 2 + 1]);
          const childPage = lerInteiroBE(bytes, cellOff, 4);
          visitar(childPage);
        }
        const rightMost = lerInteiroBE(bytes, hdrOffset + 8, 4);
        visitar(rightMost);
      } else if (pageType === 0x0d) {
        for (let i = 0; i < numCells; i++) {
          const cellOff = pageStart + ((bytes[ptrArrayOffset + i * 2] << 8) | bytes[ptrArrayOffset + i * 2 + 1]);
          const pLen = lerVarintSqlite(bytes, cellOff);
          const rId = lerVarintSqlite(bytes, cellOff + pLen.bytes);
          const payloadOff = cellOff + pLen.bytes + rId.bytes;
          // Se payload couber na página (caso padrão para mosaicos <= pageSize)
          if (payloadOff + pLen.valor <= pageStart + pageSize) {
            const cols = lerRegistoSqlite(bytes, payloadOff, pLen.valor);
            onRow(cols);
          } else {
            // Reconstruir payload com overflow pages
            const usable = pageSize;
            const maxLocal = usable - 35;
            const minLocal = ((usable - 12) * 32 / 255 | 0) - 23;
            const k = minLocal + ((pLen.valor - minLocal) % (usable - 4));
            const localLen = k <= maxLocal ? k : minLocal;
            const full = new Uint8Array(pLen.valor);
            full.set(bytes.subarray(payloadOff, payloadOff + localLen), 0);
            let copied = localLen;
            let nextOv = lerInteiroBE(bytes, payloadOff + localLen, 4);
            while (nextOv > 0 && copied < pLen.valor) {
              const ovStart = (nextOv - 1) * pageSize;
              nextOv = lerInteiroBE(bytes, ovStart, 4);
              const chunkLen = Math.min(usable - 4, pLen.valor - copied);
              full.set(bytes.subarray(ovStart + 4, ovStart + 4 + chunkLen), copied);
              copied += chunkLen;
            }
            const cols = lerRegistoSqlite(full, 0, full.length);
            onRow(cols);
          }
        }
      }
    };
    visitar(rootPage);
  }

  function tile2lon(x, z) {
    return (x / Math.pow(2, z)) * 360 - 180;
  }

  function tile2lat(y, z) {
    const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function extrairMbtiles(buffer) {
    const bytes = new Uint8Array(buffer);
    const header = new TextDecoder('ascii').decode(bytes.subarray(0, 15));
    if (header !== 'SQLite format 3') {
      throw new Error('Ficheiro MBTiles inválido (não é SQLite3).');
    }
    let pageSize = (bytes[16] << 8) | bytes[17];
    if (pageSize === 1) pageSize = 65536;

    let tilesRootPage = 0;
    let mapRootPage = 0;
    let imagesRootPage = 0;
    lerTabelaSqlite(bytes, pageSize, 1, (cols) => {
      const tipo = cols[0];
      const nome = String(cols[1] || '').toLowerCase();
      const rootPage = Number(cols[3]);
      if (tipo === 'table' && nome === 'tiles') tilesRootPage = rootPage;
      if (tipo === 'table' && nome === 'map') mapRootPage = rootPage;
      if (tipo === 'table' && nome === 'images') imagesRootPage = rootPage;
    });

    const tilesMap = new Map();
    let maxZ = -1;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

    if (tilesRootPage > 0) {
      lerTabelaSqlite(bytes, pageSize, tilesRootPage, (cols) => {
        const z = Number(cols[0]);
        const x = Number(cols[1]);
        const tmsY = Number(cols[2]);
        const data = cols[3];
        if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(tmsY) || !(data instanceof Uint8Array)) return;
        const y = (1 << z) - 1 - tmsY;
        tilesMap.set(`${z}/${x}/${y}`, data);
        if (z > maxZ) {
          maxZ = z;
          minX = x; maxX = x; minY = y; maxY = y;
        } else if (z === maxZ) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      });
    } else if (mapRootPage > 0 && imagesRootPage > 0) {
      const images = new Map();
      lerTabelaSqlite(bytes, pageSize, imagesRootPage, (cols) => {
        if (cols[0] && cols[1] instanceof Uint8Array) {
          images.set(String(cols[0]), cols[1]);
        }
      });
      lerTabelaSqlite(bytes, pageSize, mapRootPage, (cols) => {
        const z = Number(cols[0]);
        const x = Number(cols[1]);
        const tmsY = Number(cols[2]);
        const imgId = String(cols[3] || '');
        const data = images.get(imgId);
        if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(tmsY) || !data) return;
        const y = (1 << z) - 1 - tmsY;
        tilesMap.set(`${z}/${x}/${y}`, data);
        if (z > maxZ) {
          maxZ = z;
          minX = x; maxX = x; minY = y; maxY = y;
        } else if (z === maxZ) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      });
    } else {
      throw new Error('Tabela "tiles" não encontrada no ficheiro .mbtiles.');
    }

    let bounds = null;
    if (maxZ >= 0 && Number.isFinite(minX)) {
      const south = tile2lat(maxY + 1, maxZ);
      const north = tile2lat(minY, maxZ);
      const west = tile2lon(minX, maxZ);
      const east = tile2lon(maxX + 1, maxZ);
      bounds = [[south, west], [north, east]];
    }
    return { tilesMap, bounds };
  }

  function criarCamadaMbtilesLeaflet(tilesMap, opacidade) {
    const MbtilesLayer = L.GridLayer.extend({
      createTile(coords, done) {
        const img = document.createElement('img');
        img.alt = '';
        const chave = `${coords.z}/${coords.x}/${coords.y}`;
        const raw = tilesMap.get(chave);
        if (!raw) {
          setTimeout(() => done(null, img), 0);
          return img;
        }
        const blob = new Blob([raw]);
        const url = URL.createObjectURL(blob);
        img.onload = () => {
          URL.revokeObjectURL(url);
          done(null, img);
        };
        img.onerror = (e) => {
          URL.revokeObjectURL(url);
          done(e, img);
        };
        img.src = url;
        return img;
      }
    });
    return new MbtilesLayer({ opacity: opacidade, maxNativeZoom: 18, maxZoom: 19 });
  }

  function criarCamadaGeojsonCarta(geojson, opacidade) {
    return L.geoJSON(geojson, {
      style: () => ({
        color: '#38bdf8',
        weight: 2.5,
        opacity: opacidade,
        fillColor: '#0ea5e9',
        fillOpacity: Math.max(0.05, opacidade * 0.25)
      }),
      pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
        radius: 6,
        color: '#ffffff',
        weight: 1.5,
        fillColor: '#38bdf8',
        fillOpacity: opacidade,
        opacity: opacidade
      }),
      onEachFeature: (feature, layer) => {
        const nome = feature?.properties?.name || feature?.properties?.title || '';
        if (nome) layer.bindPopup(`<b>🧭 ${nome}</b>`);
      }
    });
  }

  async function montarCamadaCarta(carta, dadosExtras) {
    const mapa = window.mapaGpsNautico;
    if (!mapa) return;
    if (camadasCartasAtivas.has(carta.id)) {
      const antiga = camadasCartasAtivas.get(carta.id);
      if (mapa.hasLayer(antiga)) mapa.removeLayer(antiga);
      camadasCartasAtivas.delete(carta.id);
    }

    const op = typeof carta.opacidade === 'number' ? carta.opacidade : 0.85;
    let layer = null;

    if (carta.tipo === 'xyz') {
      layer = L.tileLayer(carta.url, {
        tms: !!carta.tms,
        opacity: op,
        maxZoom: 19,
        crossOrigin: 'anonymous'
      });
    } else {
      const dados = dadosExtras || await lerDadosCartaIdb(carta.id);
      if (!dados) return;
      if (carta.tipo === 'mbtiles') {
        const { tilesMap } = extrairMbtiles(dados);
        layer = criarCamadaMbtilesLeaflet(tilesMap, op);
      } else {
        layer = criarCamadaGeojsonCarta(dados, op);
      }
    }

    if (layer) {
      camadasCartasAtivas.set(carta.id, layer);
      if (carta.ativo) {
        layer.addTo(mapa);
      }
    }
  }

  function renderizarListaCartasImportadas() {
    const cont = document.getElementById('lmgvCartasImportadasLista');
    if (!cont) return;
    if (cartasImportadas.length === 0) {
      cont.innerHTML = '<div style="font-size:11px;color:#64748b;text-align:center;padding:4px 0;">Nenhuma carta importada ainda.</div>';
      return;
    }
    cont.innerHTML = cartasImportadas.map((c) => {
      const pct = Math.round((typeof c.opacidade === 'number' ? c.opacidade : 0.85) * 100);
      const btnCentrar = c.bounds
        ? `<button type="button" onclick="window.LmgvCore.centrarCartaImportada('${c.id}')" title="Centrar na carta" style="padding:2px 6px;border:1px solid #334155;border-radius:5px;background:#0f172a;color:#7dd3fc;font-size:10.5px;cursor:pointer;">🔍</button>`
        : '';
      return `
        <div class="carta-importada-card">
          <div class="carta-importada-topo">
            <label class="carta-importada-nome" style="cursor:pointer;">
              <input type="checkbox" ${c.ativo ? 'checked' : ''} onchange="window.LmgvCore.alternarCartaImportada('${c.id}', this.checked)">
              <span class="carta-importada-badge">${c.tipo}</span>
              <span style="overflow:hidden;text-overflow:ellipsis;">${c.nome}</span>
            </label>
            <div style="display:flex;gap:4px;flex-shrink:0;">
              ${btnCentrar}
              <button type="button" onclick="window.LmgvCore.removerCartaImportada('${c.id}')" title="Remover carta" style="padding:2px 6px;border:1px solid #7f1d1d;border-radius:5px;background:#450a0a;color:#fecaca;font-size:10.5px;cursor:pointer;">🗑️</button>
            </div>
          </div>
          <div class="carta-importada-opacidade">
            <span>Transparência:</span>
            <input type="range" min="0" max="100" value="${pct}" oninput="window.LmgvCore.atualizarOpacidadeCartaImportada('${c.id}', this.value)" style="flex:1;">
            <span style="min-width:30px;text-align:right;color:#38bdf8;font-weight:700;">${pct}%</span>
          </div>
        </div>
      `;
    }).join('');
  }

  async function importarFicheirosCarta(fileList) {
    if (!fileList || fileList.length === 0) return;
    const mapa = window.mapaGpsNautico;
    for (const file of Array.from(fileList)) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const id = `carta_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        if (ext === 'mbtiles') {
          notificar(`⏳ A processar ${file.name}...`, 3000);
          const buffer = await file.arrayBuffer();
          const { bounds } = extrairMbtiles(buffer);
          await guardarDadosCartaIdb(id, buffer);
          const carta = { id, nome: file.name, tipo: 'mbtiles', ativo: true, opacidade: 0.9, bounds };
          cartasImportadas.push(carta);
          await montarCamadaCarta(carta, buffer);
          if (bounds && mapa) mapa.fitBounds(bounds);
          notificar(`🧭 Carta MBTiles "${file.name}" importada!`, 3000);
        } else if (ext === 'geojson' || ext === 'json' || ext === 'gpx' || ext === 'kml') {
          const texto = await file.text();
          let geojson = null;
          if (ext === 'geojson' || ext === 'json') {
            geojson = JSON.parse(texto);
          } else if (ext === 'gpx' && window.toGeoJSON) {
            const xml = new DOMParser().parseFromString(texto, 'text/xml');
            geojson = window.toGeoJSON.gpx(xml);
          } else if (ext === 'kml' && window.toGeoJSON) {
            const xml = new DOMParser().parseFromString(texto, 'text/xml');
            geojson = window.toGeoJSON.kml(xml);
          }
          if (!geojson) throw new Error('Conversor indisponível.');
          const tmpLayer = criarCamadaGeojsonCarta(geojson, 0.85);
          const b = tmpLayer.getBounds();
          const bounds = b && b.isValid() ? [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]] : null;
          await guardarDadosCartaIdb(id, geojson);
          const carta = { id, nome: file.name, tipo: ext === 'json' ? 'geojson' : ext, ativo: true, opacidade: 0.85, bounds };
          cartasImportadas.push(carta);
          await montarCamadaCarta(carta, geojson);
          if (bounds && mapa) mapa.fitBounds(bounds);
          notificar(`🧭 Carta "${file.name}" importada!`, 3000);
        } else {
          notificar(`⚠️ Formato não suportado: ${file.name}`, 3000);
        }
      } catch (err) {
        console.error('Erro ao importar carta:', err);
        notificar(`⚠️ Erro ao importar ${file.name}: ${err.message || 'formato inválido'}`, 4000);
      }
    }
    guardarListaCartasLocal();
    renderizarListaCartasImportadas();
  }

  async function adicionarCartaXyz() {
    const inpNome = document.getElementById('lmgvCartaXyzNome');
    const inpUrl = document.getElementById('lmgvCartaXyzUrl');
    const chkTms = document.getElementById('lmgvCartaXyzTms');
    const url = inpUrl ? inpUrl.value.trim() : '';
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      notificar('⚠️ Insere um URL XYZ/TMS válido (http:// ou https://).');
      if (inpUrl) inpUrl.focus();
      return;
    }
    const nome = (inpNome && inpNome.value.trim()) ? inpNome.value.trim() : 'Carta Náutica Externa';
    const carta = {
      id: `xyz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      nome,
      tipo: 'xyz',
      url,
      tms: !!(chkTms && chkTms.checked),
      ativo: true,
      opacidade: 0.85,
      bounds: null
    };
    cartasImportadas.push(carta);
    guardarListaCartasLocal();
    await montarCamadaCarta(carta);
    renderizarListaCartasImportadas();
    if (inpNome) inpNome.value = '';
    if (inpUrl) inpUrl.value = '';
    if (chkTms) chkTms.checked = false;
    notificar(`🧭 Carta "${nome}" adicionada e ativada!`, 2800);
  }

  function alternarCartaImportada(id, ativo) {
    const carta = cartasImportadas.find(c => c.id === id);
    if (!carta) return;
    carta.ativo = !!ativo;
    guardarListaCartasLocal();
    const mapa = window.mapaGpsNautico;
    const layer = camadasCartasAtivas.get(id);
    if (mapa && layer) {
      if (carta.ativo) {
        if (!mapa.hasLayer(layer)) layer.addTo(mapa);
      } else {
        if (mapa.hasLayer(layer)) mapa.removeLayer(layer);
      }
    } else if (carta.ativo) {
      montarCamadaCarta(carta);
    }
  }

  function atualizarOpacidadeCartaImportada(id, valorPct) {
    const carta = cartasImportadas.find(c => c.id === id);
    if (!carta) return;
    const op = Math.max(0, Math.min(1, Number(valorPct) / 100));
    carta.opacidade = op;
    guardarListaCartasLocal();
    const layer = camadasCartasAtivas.get(id);
    if (layer) {
      if (typeof layer.setOpacity === 'function') {
        layer.setOpacity(op);
      } else if (typeof layer.setStyle === 'function') {
        layer.setStyle({ opacity: op, fillOpacity: Math.max(0.05, op * 0.25) });
      }
    }
    const card = document.querySelector(`#lmgvCartasImportadasLista input[oninput*="${id}"]`)?.parentElement;
    if (card) {
      const lbl = card.querySelector('span:last-child');
      if (lbl) lbl.textContent = `${Math.round(op * 100)}%`;
    }
  }

  function centrarCartaImportada(id) {
    const carta = cartasImportadas.find(c => c.id === id);
    if (!carta || !carta.bounds || !window.mapaGpsNautico) return;
    if (typeof window.setModoSeguir === 'function') window.setModoSeguir(false);
    window.mapaGpsNautico.fitBounds(carta.bounds);
  }

  async function removerCartaImportada(id) {
    const mapa = window.mapaGpsNautico;
    const layer = camadasCartasAtivas.get(id);
    if (mapa && layer && mapa.hasLayer(layer)) {
      mapa.removeLayer(layer);
    }
    camadasCartasAtivas.delete(id);
    cartasImportadas = cartasImportadas.filter(c => c.id !== id);
    guardarListaCartasLocal();
    await apagarDadosCartaIdb(id);
    renderizarListaCartasImportadas();
    notificar('🗑️ Carta removida.', 2000);
  }

  async function restaurarCartasImportadasAoIniciar() {
    carregarListaCartasLocal();
    renderizarListaCartasImportadas();
    if (cartasImportadas.length === 0) return;
    let tentativas = 0;
    const tentar = async () => {
      if (window.mapaGpsNautico) {
        for (const c of cartasImportadas) {
          await montarCamadaCarta(c);
        }
      } else if (tentativas < 25) {
        tentativas++;
        setTimeout(tentar, 200);
      }
    };
    tentar();
  }

  // ==========================================
  // INICIALIZAÇÃO
  // ==========================================
  document.addEventListener('DOMContentLoaded', () => {
    const opSalva = localStorage.getItem(KEY_BATIMETRIA_OPACIDADE);
    const opInicial = opSalva !== null ? opSalva : '70';
    const slider = document.getElementById('lmgvBatimetriaOpacidade');
    if (slider) slider.value = opInicial;
    const lbl = document.getElementById('lmgvBatimetriaOpacidadeLbl');
    if (lbl) lbl.textContent = `${opInicial}%`;

    // Garantir que a carta base OpenStreetMap arranca selecionada e OpenSeaMap ativo
    const radioOsm = document.querySelector('input[name="lmgvBaseLayer"][value="terrestre"]');
    if (radioOsm) radioOsm.checked = true;
    const chkSea = document.getElementById('chkLmgvOpenSeaMap');
    if (chkSea) chkSea.checked = true;
    const chkBat = document.getElementById('chkLmgvBatimetria');
    if (chkBat) chkBat.checked = false;
    const chkIso = document.getElementById('chkLmgvIsobatas');
    if (chkIso) chkIso.checked = false;

    restaurarCartasImportadasAoIniciar();
  });

  window.LmgvCore = {
    obterEstadoLicenca,
    podeCriarMarca: () => verificarBloqueioTrial('O período gratuito de 30 dias terminou. As suas marcas estão seguras e pode exportá-las, mas criar novas marcas requer ativação.'),
    podeUsarCamadaAvancada: () => verificarBloqueioTrial('As camadas avançadas requerem ativação após os 30 dias.'),
    abrirModalLicenca,
    fecharModalLicenca,
    tentarAtivarCodigo,
    aceitarBoasVindas,
    abrirModalOpiniao,
    fecharModalOpiniao,
    enviarOpiniaoEmail,
    copiarOpiniaoWhatsapp,
    abrirWhatsappOpiniao,
    alternarPainelCamadas,
    irParaRegiaoPortugal,
    selecionarCamadaBase,
    alternarCamadaOverlay,
    atualizarOpacidadeBatimetria,
    iniciarDownloadZonaOffline,
    cancelarDownloadZonaOffline,
    importarFicheirosCarta,
    adicionarCartaXyz,
    alternarCartaImportada,
    atualizarOpacidadeCartaImportada,
    centrarCartaImportada,
    removerCartaImportada
  };
})();
