/**
 * Agente IA de Pesca — Ligação Inteligente em 3 Níveis
 * Nível 1: VigilanteAI Local (http://127.0.0.1:8765/api/chat ou IP local configurável)
 * Nível 2: Motor Local Offline em JavaScript (análise direta do Diário no mar)
 * Nível 3: Copiar Pergunta + Contexto formatado para PocketPal AI / Gemini
 */
(() => {
  const CHAVE_URL_VIGILANTE = 'gps_nautico_vigilante_url';
  const URL_PADRAO = 'http://192.168.1.195:8765';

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
      clearTimeout(window.__toastIaPescaTimer);
      window.__toastIaPescaTimer = setTimeout(() => toast.classList.remove('visivel'), 3200);
    }
  }

  function obterUrlVigilante() {
    try {
      const val = localStorage.getItem(CHAVE_URL_VIGILANTE);
      return val && val.trim() ? val.trim() : URL_PADRAO;
    } catch (_) {
      return URL_PADRAO;
    }
  }

  function obterEndpointChat() {
    const base = obterUrlVigilante().replace(/\/+$/, '');
    return base.endsWith('/api/chat') ? base : `${base}/api/chat`;
  }

  function guardarUrlVigilante(novaUrl) {
    const limpa = (novaUrl || '').trim() || URL_PADRAO;
    try {
      localStorage.setItem(CHAVE_URL_VIGILANTE, limpa);
    } catch (_) {}
    return limpa;
  }

  function obterContextoAtual() {
    let base = {
      dataHoje: new Date().toISOString().slice(0, 10),
      faseLuaAtual: 'Desconhecida',
      posicaoAtual: null,
      pesqueiroSelecionado: null,
      totalRegistosDiario: 0,
      ultimosRegistos: []
    };
    if (window.DiarioPesca && typeof window.DiarioPesca.obterContextoResumido === 'function') {
      base = window.DiarioPesca.obterContextoResumido(15);
    }
    if (window.MeteorologiaMaritima && typeof window.MeteorologiaMaritima.obterResumoParaIA === 'function') {
      base.meteorologia = window.MeteorologiaMaritima.obterResumoParaIA();
    }
    return base;
  }

  function obterTodosRegistos() {
    if (window.DiarioPesca && typeof window.DiarioPesca.obterRegistos === 'function') {
      return window.DiarioPesca.obterRegistos();
    }
    return [];
  }

  function formatarPromptCompleto(pergunta, ctx) {
    const posTxt = ctx.posicaoAtual
      ? `${ctx.posicaoAtual.lat.toFixed(5)}, ${ctx.posicaoAtual.lon.toFixed(5)}`
      : 'Sem fix GPS';
    const alvoTxt = ctx.pesqueiroSelecionado
      ? `${ctx.pesqueiroSelecionado.nome} (${ctx.pesqueiroSelecionado.lat.toFixed(4)}, ${ctx.pesqueiroSelecionado.lon.toFixed(4)})`
      : 'Nenhum selecionado';

    const linhasRegistos = (ctx.ultimosRegistos || []).map((r, i) => {
      const lembrete = r.lembrete ? ` | Lembrete: ${r.lembrete}${r.lembreteData ? ` (${r.lembreteData})` : ''}` : '';
      const aguaTxt = r.corAgua ? ` | Água: ${r.corAgua}` : '';
      const alturaTxt = r.alturaPesca ? ` | Altura: ${r.alturaPesca}` : '';
      const palhacoTxt = r.palhacoCor ? ` | Palhaço(s): ${r.palhacoCor}${r.toneiraBase ? ` (Toneira: ${r.toneiraBase})` : ''}` : '';
      return `${i + 1}. [${r.data} ${r.hora || ''}] ${r.pesqueiro} | ${r.faseLua || '-'} | ${r.especie} (${r.quantidade || '-'}) | Arte: ${r.arte || '-'}${palhacoTxt} | Maré: ${r.mare || '-'}${aguaTxt}${alturaTxt} | Mar: ${r.estadoMar || '-'} ${r.vento || ''}${lembrete}`;
    });

    const meteoLinha = ctx.meteorologia?.disponivel
      ? `\nCondições Marítimas & Hora do Peixe: ${ctx.meteorologia.textoResumo}\n`
      : '\n';

    return (
      `És um especialista em pesca marítima e navegação costeira em Portugal.\n` +
      `Data: ${ctx.dataHoje} | Lua: ${ctx.faseLuaAtual}\n` +
      `Posição Atual: ${posTxt} | Pesqueiro Alvo: ${alvoTxt}` +
      meteoLinha +
      `Últimos Registos do Diário (${linhasRegistos.length} de ${ctx.totalRegistosDiario}):\n` +
      (linhasRegistos.length ? linhasRegistos.join('\n') : '(Diário ainda sem registos)') +
      `\n\nPergunta do Mestre: ${pergunta}`
    );
  }

  // ==========================================
  // NÍVEL 2: MOTOR LOCAL OFFLINE (NO MAR)
  // ==========================================
  function extrairPesoKg(quantidade) {
    const txt = String(quantidade || '').trim().toLowerCase();
    if (!txt) return null;
    if (/^(0|nada|grade|zero|sem captura)$/i.test(txt)) return 0;

    let soma = 0;
    let encontrou = false;

    const matchesKg = [...txt.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:kg|kilos?|quilos?)\b/gi)];
    for (const m of matchesKg) {
      const val = parseFloat(m[1].replace(',', '.'));
      if (Number.isFinite(val)) {
        soma += val;
        encontrou = true;
      }
    }

    const matchesG = [...txt.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:g|gr|gramas?)\b/gi)];
    for (const m of matchesG) {
      const raw = m[1].replace(',', '.');
      const val = parseFloat(raw);
      if (Number.isFinite(val)) {
        // Ex.: "0.900g" significa 0.900 kg (900 g) e não 0.0009 kg
        soma += (raw.includes('.') && val < 10) ? val : (val / 1000);
        encontrou = true;
      }
    }

    return encontrou ? soma : null;
  }

  function formatarKg(valor) {
    if (!Number.isFinite(valor)) return '-';
    return `${valor.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')} kg`;
  }

  function formatarMesEpoca(anoMes) {
    const meses = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const [ano, mes] = String(anoMes || '').split('-');
    const idx = Number(mes) - 1;
    if (ano && idx >= 0 && idx < 12) return `${meses[idx]}/${ano}`;
    return anoMes || 'Sem data';
  }

  function analisarDiarioOffline(pergunta, ctx, registos) {
    const q = (pergunta || '').toLowerCase();
    const hoje = new Date();
    const mesAtual = hoje.getMonth() + 1;
    const luaAtualNome = (ctx.faseLuaAtual || '').replace(/^[^\wÀ-ÿ]+\s*/, '').trim();

    const meteoBloco = ctx.meteorologia?.disponivel && ctx.meteorologia.atual
      ? `\n🌤️ **Mar & Tempo:** ${ctx.meteorologia.atual.ventoTexto} · Vaga ${ctx.meteorologia.atual.vagaTexto || '--'} · Água ${ctx.meteorologia.atual.tempAguaTexto || '--'} · Maré ${ctx.meteorologia.atual.mare.estado}` +
        `\n🎣 **Atividade Agora:** ${ctx.meteorologia.atual.indicePesca}% (${ctx.meteorologia.atual.nivelPesca})` +
        (ctx.meteorologia.janelasHoje?.length
          ? `\n🔥 **Melhores Janelas Hoje:** ${ctx.meteorologia.janelasHoje.map((j) => `${j.horario} (${j.indice}% ${j.motivo})`).join(' | ')}`
          : '')
      : '';

    if (!registos || registos.length === 0) {
      return (
        `Ainda não tens registos no Diário de Pesca.\n\n` +
        `📍 **Contexto Atual:** ${ctx.dataHoje} · ${ctx.faseLuaAtual}${meteoBloco}\n\n` +
        `💡 **Sugestão:** Cria alguns registos no botão "📓 Diário -> ➕ Novo Registo" (espécie, arte, maré e lembrete) para que o motor offline possa cruzar a lua, a época e os teus pesqueiros.`
      );
    }

    // Filtrar por espécie mencionada na pergunta, se houver
    const especiesConhecidas = ['lula', 'choco', 'pargo', 'safia', 'robalo', 'polvo', 'dourada', 'sargo', 'besugo', 'carapau', 'cavala'];
    const especiePedida = especiesConhecidas.find((esp) => q.includes(esp)) || null;

    const baseRegistos = especiePedida
      ? registos.filter((r) => `${r.especie} ${r.arte} ${r.lembrete}`.toLowerCase().includes(especiePedida))
      : registos;

    const candidatos = baseRegistos.length > 0 ? baseRegistos : registos;

    // Pontuar registos por relevância atual (lua, mês, qualidade, proximidade)
    const pontuados = candidatos.map((r) => {
      let score = 0;
      const motivos = [];
      if (r.qualidade === 'boa') {
        score += 3;
        motivos.push('Boa captura');
      }
      if (r.faseLua && luaAtualNome && r.faseLua.toLowerCase() === luaAtualNome.toLowerCase()) {
        score += 3;
        motivos.push(`Mesma lua (${r.faseLua})`);
      }
      const mesReg = Number(String(r.data || '').split('-')[1]);
      if (mesReg === mesAtual) {
        score += 2;
        motivos.push('Mesma época/mês');
      }
      let distKm = null;
      if (ctx.posicaoAtual && Number.isFinite(r.lat) && Number.isFinite(r.lon) && window.DiarioPesca) {
        distKm = window.DiarioPesca.calcularDistanciaMetros(ctx.posicaoAtual.lat, ctx.posicaoAtual.lon, r.lat, r.lon) / 1000;
        if (distKm <= 5) {
          score += 2;
          motivos.push(`Perto (${distKm.toFixed(1)} km)`);
        }
      }
      return { r, score, motivos, distKm };
    });

    pontuados.sort((a, b) => b.score - a.score);

    // Estatísticas gerais (para Análise ou Sugestão)
    const contEspecies = {};
    const contArtes = {};
    const contMares = {};
    const contLuas = {};

    candidatos.forEach((r) => {
      if (r.especie) contEspecies[r.especie] = (contEspecies[r.especie] || 0) + 1;
      if (r.arte) contArtes[r.arte] = (contArtes[r.arte] || 0) + 1;
      if (r.mare) contMares[r.mare] = (contMares[r.mare] || 0) + 1;
      if (r.faseLua) contLuas[r.faseLua] = (contLuas[r.faseLua] || 0) + 1;
    });

    const topKey = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1])[0];
    const topEsp = topKey(contEspecies);
    const topArte = topKey(contArtes);
    const topMare = topKey(contMares);
    const topLua = topKey(contLuas);

    // Lembretes futuros relevantes
    const lembretes = registos
      .filter((r) => r.lembrete || r.lembreteData)
      .slice(0, 5);

    // Resposta adaptada ao tipo de pedido
    if (q.includes('plano') || q.includes('próxima saída') || q.includes('proxima saida')) {
      const linhasLemb = lembretes.length
        ? lembretes.map((r) => `• **${r.pesqueiro}** (${r.lembreteData || 'Sem data'}): ${r.lembrete || r.especie}`).join('\n')
        : '• Sem lembretes futuros agendados ainda.';
      const top1 = pontuados[0]?.r;
      return (
        `🔮 **Plano Offline para a Próxima Saída** (${ctx.dataHoje} · ${ctx.faseLuaAtual})\n\n` +
        `**1. Lembretes da Memória Futura:**\n${linhasLemb}\n\n` +
        `**2. Pesqueiro Prioritário para Hoje:**\n` +
        (top1
          ? `• **${top1.pesqueiro}** — Último sucesso: ${top1.especie} (${top1.quantidade || '-'}) com **${top1.arte || 'arte habitual'}** na maré **${top1.mare || '-'}**.`
          : '• Sem dados suficientes.') +
        `\n\n**3. Preparação Recomendada:**\n` +
        `• Arte principal: **${topArte ? topArte[0] : 'Toneiras / Cana'}**\n` +
        `• Melhor maré histórica: **${topMare ? topMare[0] : 'Enchente'}**`
      );
    }

    if (q.includes('analisa') || q.includes('padr') || q.includes('resum')) {
      let totalKg = 0;
      let totalComPeso = 0;
      let recorde = null;

      const porPesqueiro = {};
      const porMare = {};
      const porLua = {};
      const porMes = {};
      const porPalhaco = {};
      const porCorMare = {};
      const porCorLua = {};
      const porCorAgua = {};
      const porCorAguaPalhaco = {};
      const porCorAguaLua = {};
      const porCorAguaMare = {};

      const acumularGrupo = (mapa, chave, peso, extra = {}) => {
        if (!mapa[chave]) {
          mapa[chave] = { nome: extra.nome || chave, saidas: 0, comPeso: 0, totalKg: 0, boas: 0, toneiras: {} };
        }
        const g = mapa[chave];
        g.saidas += 1;
        if (extra.boa) g.boas += 1;
        if (extra.toneira) {
          g.toneiras[extra.toneira] = (g.toneiras[extra.toneira] || 0) + 1;
        }
        if (peso !== null) {
          g.comPeso += 1;
          g.totalKg += peso;
        }
      };

      const extrairCoresPalhaco = (r) => {
        let bruto = String(r.palhacoCor || '').trim();
        if (!bruto) {
          const arteLower = String(r.arte || '').toLowerCase();
          if (arteLower.includes('palhaç') || arteLower.includes('palhac')) {
            const achadas = [];
            if (arteLower.includes('verde')) achadas.push('Verde');
            if (arteLower.includes('azul')) achadas.push('Azul');
            if (arteLower.includes('rosa')) achadas.push('Rosa');
            if (arteLower.includes('laranja')) achadas.push('Laranja');
            if (arteLower.includes('amarel')) achadas.push('Amarelo');
            bruto = achadas.join(', ');
          }
        }
        if (!bruto) return [{ chave: '__outras__', nome: 'Outras / Sem cor registada', temCor: false }];

        const partes = bruto
          .split(/\s*,\s*|\s+e\s+/i)
          .map((p) => p.trim())
          .filter(Boolean);

        if (!partes.length) return [{ chave: '__outras__', nome: 'Outras / Sem cor registada', temCor: false }];

        const unicas = new Map();
        partes.forEach((p) => {
          const low = p.toLowerCase();
          const nome = p.charAt(0).toUpperCase() + p.slice(1);
          if (!unicas.has(low)) unicas.set(low, { chave: low, nome, temCor: true });
        });
        return Array.from(unicas.values());
      };

      candidatos.forEach((r) => {
        const peso = extrairPesoKg(r.quantidade);
        if (peso !== null) {
          totalKg += peso;
          totalComPeso += 1;
          if (!recorde || peso > recorde.peso) {
            recorde = { peso, data: r.data || '-', local: r.pesqueiro || 'Sem nome' };
          }
        }

        const nomePesq = (r.pesqueiro || 'Sem nome').trim();
        acumularGrupo(porPesqueiro, nomePesq.toLowerCase(), peso, { nome: nomePesq, boa: r.qualidade === 'boa' });

        if (r.mare) {
          acumularGrupo(porMare, r.mare.trim().toLowerCase(), peso, { nome: r.mare.trim() });
        }
        if (r.faseLua) {
          acumularGrupo(porLua, r.faseLua.trim(), peso, { nome: r.faseLua.trim() });
        }
        const anoMes = String(r.data || '').slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(anoMes)) {
          acumularGrupo(porMes, anoMes, peso, { nome: formatarMesEpoca(anoMes) });
        }
        const coresPal = extrairCoresPalhaco(r);
        const corAgua = String(r.corAgua || '').trim();
        if (corAgua) {
          acumularGrupo(porCorAgua, corAgua, peso, { nome: corAgua });
          if (r.faseLua) {
            if (!porCorAguaLua[corAgua]) porCorAguaLua[corAgua] = {};
            acumularGrupo(porCorAguaLua[corAgua], r.faseLua.trim(), peso, { nome: r.faseLua.trim() });
          }
          if (r.mare) {
            if (!porCorAguaMare[corAgua]) porCorAguaMare[corAgua] = {};
            acumularGrupo(porCorAguaMare[corAgua], r.mare.trim(), peso, { nome: r.mare.trim() });
          }
        }
        coresPal.forEach((pal) => {
          const toneiraUsada = (r.toneiraBase || '').trim() || (pal.temCor ? 'Branca e Vermelha' : '');
          acumularGrupo(porPalhaco, pal.chave, peso, { nome: pal.nome, toneira: toneiraUsada });
          if (pal.temCor && corAgua) {
            if (!porCorAguaPalhaco[corAgua]) porCorAguaPalhaco[corAgua] = {};
            acumularGrupo(porCorAguaPalhaco[corAgua], pal.chave, peso, { nome: pal.nome });
          }
          if (pal.temCor && r.mare) {
            const mKey = r.mare.trim().toLowerCase();
            if (!porCorMare[mKey]) porCorMare[mKey] = {};
            acumularGrupo(porCorMare[mKey], pal.chave, peso, { nome: pal.nome });
          }
          if (pal.temCor && r.faseLua) {
            const lKey = r.faseLua.trim();
            if (!porCorLua[lKey]) porCorLua[lKey] = {};
            acumularGrupo(porCorLua[lKey], pal.chave, peso, { nome: pal.nome });
          }
        });
      });

      const mediaGeralKg = totalComPeso > 0 ? totalKg / totalComPeso : null;
      const notaPeso = totalComPeso > 0 && totalComPeso < candidatos.length
        ? ` (em ${totalComPeso}/${candidatos.length} com peso)`
        : '';

      const recordeTxt = recorde && recorde.peso > 0
        ? `${formatarKg(recorde.peso)} — ${recorde.data} · **${recorde.local}**`
        : 'Sem peso em kg registado';

      // Top 3 Pesqueiros distintos (agrupados, sem repetir a mesma marca)
      const topPesqueiros = Object.values(porPesqueiro)
        .sort((a, b) => (b.totalKg - a.totalKg) || ((b.comPeso ? b.totalKg / b.comPeso : 0) - (a.comPeso ? a.totalKg / a.comPeso : 0)) || (b.saidas - a.saidas) || (b.boas - a.boas))
        .slice(0, 3);

      const linhasTopPesqueiros = topPesqueiros.map((p, i) => {
        const pesoInfo = p.comPeso > 0
          ? `Total: ${formatarKg(p.totalKg)} · Média: ${formatarKg(p.totalKg / p.comPeso)}/saída`
          : 'Sem peso em kg';
        return `${i + 1}. **${p.nome}** — ${p.saidas} ${p.saidas === 1 ? 'saída' : 'saídas'} · ${pesoInfo}`;
      }).join('\n');

      // Maré: Vazante vs Enchente (e Estofo se existir)
      const formatarGrupoMedia = (g) => {
        if (!g) return 'Sem registos';
        return g.comPeso > 0
          ? `${formatarKg(g.totalKg / g.comPeso)}/saída (${g.saidas}x)`
          : `${g.saidas}x (sem kg)`;
      };
      const resumoMare = [
        `Vazante: ${formatarGrupoMedia(porMare.vazante)}`,
        `Enchente: ${formatarGrupoMedia(porMare.enchente)}`,
        ...(porMare.estofo ? [`Estofo: ${formatarGrupoMedia(porMare.estofo)}`] : [])
      ].join(' | ');

      // Fase da Lua
      const listaLua = Object.values(porLua)
        .sort((a, b) => ((b.comPeso ? b.totalKg / b.comPeso : -1) - (a.comPeso ? a.totalKg / a.comPeso : -1)) || (b.saidas - a.saidas));
      const resumoLua = listaLua.length
        ? listaLua.map((l) => `${l.nome}: ${formatarGrupoMedia(l)}`).join(' | ')
        : 'Sem registos';

      // Comparação por Mês/Época (ordenado do mais recente para o mais antigo)
      const listaMeses = Object.entries(porMes)
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 6);
      const resumoMeses = listaMeses.length
        ? listaMeses.map(([, m]) => {
            const det = m.comPeso > 0
              ? `${formatarKg(m.totalKg)} (${m.saidas}x, média ${formatarKg(m.totalKg / m.comPeso)})`
              : `${m.saidas}x (sem kg)`;
            return `${m.nome}: ${det}`;
          }).join(' | ')
        : 'Sem datas registadas';

      // Tendência das últimas 3 a 5 saídas com peso (ordenadas cronologicamente)
      const ultimasComPeso = candidatos
        .map((r) => ({
          chaveData: `${r.data || ''} ${r.hora || '00:00'}`,
          peso: extrairPesoKg(r.quantidade)
        }))
        .filter((x) => x.peso !== null)
        .sort((a, b) => a.chaveData.localeCompare(b.chaveData))
        .slice(-5);

      let tendenciaTxt = 'Dados insuficientes (mín. 3 saídas com peso em kg).';
      if (ultimasComPeso.length >= 3) {
        const meio = Math.floor(ultimasComPeso.length / 2);
        const antes = ultimasComPeso.slice(0, meio);
        const recente = ultimasComPeso.slice(meio);
        const mediaAntes = antes.reduce((s, x) => s + x.peso, 0) / antes.length;
        const mediaRecente = recente.reduce((s, x) => s + x.peso, 0) / recente.length;

        let estadoTendencia = '➡️ Estável';
        if (mediaAntes === 0 && mediaRecente > 0) {
          estadoTendencia = '📈 A subir';
        } else if (mediaAntes > 0) {
          const diff = (mediaRecente - mediaAntes) / mediaAntes;
          if (diff > 0.1) estadoTendencia = '📈 A subir';
          else if (diff < -0.1) estadoTendencia = '📉 A baixar';
        }
        const seq = ultimasComPeso.map((x) => formatarKg(x.peso)).join(' → ');
        tendenciaTxt = `${estadoTendencia} (últimas ${ultimasComPeso.length} saídas: ${seq})`;
      }

      // Comparação por Palhaço / Montagem (Conjunto Lula)
      const listaPalhacos = Object.entries(porPalhaco)
        .sort(([ka, a], [kb, b]) => {
          if (ka === '__outras__') return 1;
          if (kb === '__outras__') return -1;
          const medA = a.comPeso > 0 ? a.totalKg / a.comPeso : -1;
          const medB = b.comPeso > 0 ? b.totalKg / b.comPeso : -1;
          return (medB - medA) || (b.saidas - a.saidas);
        })
        .map(([, v]) => v);

      const linhasPalhacos = listaPalhacos.map((p) => {
        const topToneira = Object.entries(p.toneiras).sort((a, b) => b[1] - a[1])[0]?.[0];
        const toneiraInfo = topToneira ? ` (Toneira: ${topToneira})` : '';
        const pesoInfo = p.comPeso > 0
          ? `Total: ${formatarKg(p.totalKg)} · Média: ${formatarKg(p.totalKg / p.comPeso)}/saída`
          : 'Sem peso em kg';
        return `• **${p.nome}**${toneiraInfo}: ${p.saidas} ${p.saidas === 1 ? 'saída' : 'saídas'} · ${pesoInfo}`;
      }).join('\n');

      const melhorPorMapa = (mapa) => {
        if (!mapa) return null;
        return Object.values(mapa)
          .sort((a, b) => {
            const medA = a.comPeso > 0 ? a.totalKg / a.comPeso : -1;
            const medB = b.comPeso > 0 ? b.totalKg / b.comPeso : -1;
            return (medB - medA) || (b.saidas - a.saidas);
          })[0] || null;
      };

      const formatarMelhorCorGrupo = (rotulo, g) => {
        if (!g) return `${rotulo}: sem cor registada`;
        const det = g.comPeso > 0
          ? `${formatarKg(g.totalKg / g.comPeso)}/saída (${g.saidas}x)`
          : `${g.saidas}x`;
        return `${rotulo}: **${g.nome}** (${det})`;
      };

      const resumoCorMare = [
        formatarMelhorCorGrupo('Vazante', melhorPorMapa(porCorMare.vazante)),
        formatarMelhorCorGrupo('Enchente', melhorPorMapa(porCorMare.enchente)),
        ...(porCorMare.estofo ? [formatarMelhorCorGrupo('Estofo', melhorPorMapa(porCorMare.estofo))] : [])
      ].join(' | ');

      const resumoCorLua = Object.keys(porCorLua).length
        ? Object.entries(porCorLua)
            .map(([fase, mapa]) => formatarMelhorCorGrupo(fase, melhorPorMapa(mapa)))
            .join(' | ')
        : 'Sem dados de cor por lua';

      // Melhor combinação global (cor + maré / lua)
      const melhorMareEntry = Object.entries(porCorMare)
        .map(([mareKey, mapa]) => ({ mare: mareKey.charAt(0).toUpperCase() + mareKey.slice(1), g: melhorPorMapa(mapa) }))
        .filter((x) => x.g)
        .sort((a, b) => {
          const medA = a.g.comPeso > 0 ? a.g.totalKg / a.g.comPeso : -1;
          const medB = b.g.comPeso > 0 ? b.g.totalKg / b.g.comPeso : -1;
          return (medB - medA) || (b.g.saidas - a.g.saidas);
        })[0] || null;

      const melhorLuaDaCor = melhorMareEntry
        ? Object.entries(porCorLua)
            .map(([fase, mapa]) => ({ fase, g: mapa[melhorMareEntry.g.nome.toLowerCase()] }))
            .filter((x) => x.g)
            .sort((a, b) => {
              const medA = a.g.comPeso > 0 ? a.g.totalKg / a.g.comPeso : -1;
              const medB = b.g.comPeso > 0 ? b.g.totalKg / b.g.comPeso : -1;
              return (medB - medA) || (b.g.saidas - a.g.saidas);
            })[0] || null
        : null;

      const melhorCombTxt = melhorMareEntry
        ? `**${melhorMareEntry.g.nome}** na **${melhorMareEntry.mare}**${melhorLuaDaCor ? ` / **${melhorLuaDaCor.fase}**` : ''}${melhorMareEntry.g.comPeso > 0 ? ` (${formatarKg(melhorMareEntry.g.totalKg / melhorMareEntry.g.comPeso)}/saída)` : ''}`
        : 'Sem dados suficientes com cor + maré';

      const linhasCorAgua = Object.values(porCorAgua)
        .sort((a, b) => ((b.comPeso ? b.totalKg / b.comPeso : -1) - (a.comPeso ? a.totalKg / a.comPeso : -1)) || (b.saidas - a.saidas))
        .map((ag) => {
          const pesoInfo = ag.comPeso > 0
            ? `média ${formatarKg(ag.totalKg / ag.comPeso)}/saída (${ag.saidas}x)`
            : `${ag.saidas}x (sem kg)`;
          const melPal = melhorPorMapa(porCorAguaPalhaco[ag.nome]);
          const melLua = melhorPorMapa(porCorAguaLua[ag.nome]);
          const melMare = melhorPorMapa(porCorAguaMare[ag.nome]);
          const extras = [
            melPal ? `Palhaço: **${melPal.nome}**` : '',
            melLua ? `Lua: ${melLua.nome}` : '',
            melMare ? `Maré: ${melMare.nome}` : ''
          ].filter(Boolean).join(' · ');
          return `• **${ag.nome}:** ${pesoInfo}${extras ? ` — ${extras}` : ''}`;
        })
        .join('\n');

      return (
        `📊 **Análise Offline do Diário** (${candidatos.length} registos${especiePedida ? ` de ${especiePedida}` : ''})\n\n` +
        `**1. Totais & Recorde:**\n` +
        `• **Total pescado:** ${totalComPeso > 0 ? formatarKg(totalKg) : '0 kg (sem pesos em kg)'}${notaPeso}\n` +
        `• **Média por saída:** ${mediaGeralKg !== null ? formatarKg(mediaGeralKg) : '-'}\n` +
        `• **Maior recorde:** ${recordeTxt}\n` +
        `• **Espécie / Arte principal:** ${topEsp ? `${topEsp[0]} (${topEsp[1]}x)` : '-'} · ${topArte ? `${topArte[0]} (${topArte[1]}x)` : '-'}\n\n` +
        `**2. Top 3 Pesqueiros (agrupado):**\n${linhasTopPesqueiros || '• Sem dados'}\n\n` +
        `**3. Média por Maré & Fase da Lua:**\n` +
        `• **Maré (Vazante vs. Enchente):** ${resumoMare}\n` +
        `• **Fase da Lua:** ${resumoLua}\n\n` +
        `**4. Mês/Época & Tendência:**\n` +
        `• **Por Mês/Época:** ${resumoMeses}\n` +
        `• **Tendência:** ${tendenciaTxt}\n\n` +
        `**5. Palhaço(s) / Montagem (Conjunto Lula):**\n${linhasPalhacos || '• Sem dados'}\n` +
        `• **Por Maré (melhor cor):** ${resumoCorMare}\n` +
        `• **Por Fase da Lua (melhor cor):** ${resumoCorLua}\n` +
        `🏆 **Melhor combinação:** ${melhorCombTxt}\n\n` +
        `**6. Cor da Água × Palhaços, Lua & Maré:**\n${linhasCorAgua || '• Sem registos com Cor da água preenchida ainda.'}`
      );
    }

    // Default: Sugerir Pesqueiro Hoje / Pergunta Livre
    const top3 = pontuados.slice(0, 3);
    return (
      `🎯 **Recomendação Offline para Hoje** (${ctx.dataHoje} · ${ctx.faseLuaAtual})\n\n` +
      top3
        .map(
          (p, i) =>
            `${i + 1}. **${p.r.pesqueiro}**${p.distKm !== null ? ` (${p.distKm.toFixed(1)} km)` : ''}\n` +
            `   🐟 ${p.r.especie} ${p.r.quantidade ? `(${p.r.quantidade})` : ''} · 🎣 ${p.r.arte || '-'} · 🌊 Maré ${p.r.mare || '-'}\n` +
            `   📌 Motivos: ${p.motivos.length ? p.motivos.join(' · ') : `Registo de ${p.r.data}`}` +
            (p.r.lembrete ? `\n   🔮 Lembrete: ${p.r.lembrete}` : '')
        )
        .join('\n\n') +
      `\n\n💡 **Padrão Geral:** Arte **${topArte ? topArte[0] : '-'}** na maré **${topMare ? topMare[0] : '-'}**.` +
      (meteoBloco ? `\n${meteoBloco}` : '')
    );
  }

  // ==========================================
  // EXECUÇÃO EM 3 NÍVEIS
  // ==========================================
  function formatarTextoRespostaHtml(texto) {
    return escaparHtml(texto)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/\n/g, '<br>');
  }

  function mostrarResposta(texto, nivel) {
    const resEl = document.getElementById('agentePescaResposta');
    const badgeEl = document.getElementById('agentePescaNivelBadge');
    if (badgeEl) {
      if (nivel === 1) {
        badgeEl.textContent = '🟢 VigilanteAI (Local)';
        badgeEl.className = 'agente-nivel-badge nivel-1';
      } else {
        badgeEl.textContent = '🟡 Motor Offline (No Mar)';
        badgeEl.className = 'agente-nivel-badge nivel-2';
      }
      badgeEl.style.display = 'inline-block';
    }
    if (resEl) {
      resEl.innerHTML = formatarTextoRespostaHtml(texto);
    }
  }

  async function perguntarAgente(perguntaTexto) {
    const pergunta = (perguntaTexto || '').trim();
    if (!pergunta) {
      notificar('✏️ Escreve uma pergunta ou usa um botão rápido.');
      return;
    }

    const inp = document.getElementById('agentePescaInput');
    if (inp && inp.value !== pergunta) inp.value = pergunta;

    const resEl = document.getElementById('agentePescaResposta');
    const badgeEl = document.getElementById('agentePescaNivelBadge');
    if (badgeEl) badgeEl.style.display = 'none';
    if (resEl) resEl.innerHTML = `<span style="color:#93c5fd;">⏳ A contactar VigilanteAI...</span>`;

    const ctx = obterContextoAtual();
    const registos = obterTodosRegistos();
    const url = obterEndpointChat();
    const promptCompleto = formatarPromptCompleto(pergunta, ctx);

    // Nível 1: Tentar VigilanteAI local/LAN
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mensagem: promptCompleto,
          contexto_pesca: ctx
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);

      if (resp.ok) {
        const dados = await resp.json();
        if (dados && dados.resposta) {
          mostrarResposta(dados.resposta, 1);
          return;
        }
      }
    } catch (_) {
      // Falhou rede/CORS/timeout -> fallback automático para Nível 2
    }

    // Nível 2: Motor Offline em JS
    const respostaOffline = analisarDiarioOffline(pergunta, ctx, registos);
    mostrarResposta(respostaOffline, 2);
  }

  // Nível 3: Copiar para PocketPal / Gemini
  async function copiarParaIaExterna() {
    const inp = document.getElementById('agentePescaInput');
    const pergunta = (inp?.value || '').trim() || 'Qual o melhor pesqueiro, arte e estratégia para hoje com base no meu Diário de Pesca?';
    const ctx = obterContextoAtual();
    const texto = formatarPromptCompleto(pergunta, ctx);

    try {
      await navigator.clipboard.writeText(texto);
      notificar('📋 Pergunta + Diário copiados! Cola no PocketPal AI ou Gemini.');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = texto;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        notificar('📋 Pergunta + Diário copiados! Cola no PocketPal AI ou Gemini.');
      } catch (e) {
        notificar('⚠️ Não foi possível copiar automaticamente.');
      }
      document.body.removeChild(ta);
    }
  }

  // ==========================================
  // CONSTRUÇÃO DA UI & DEFINIÇÕES
  // ==========================================
  function construirPainelHtml() {
    if (document.getElementById('agentePescaPainel')) return;

    const painel = document.createElement('aside');
    painel.id = 'agentePescaPainel';
    painel.className = 'agente-pesca-painel';
    painel.style.display = 'none';
    painel.innerHTML = `
      <div class="agente-header">
        <div class="agente-header-titulo">🤖 Agente IA de Pesca</div>
        <button type="button" id="btnFecharAgentePesca" class="diario-btn-fechar">✖</button>
      </div>

      <div class="agente-body">
        <div class="agente-rapidos">
          <button type="button" class="agente-btn-rapido" data-pergunta="Sugere o melhor pesqueiro, isco e estratégia para hoje cruzando a data, fase da lua, maré e o meu Diário.">🎯 Sugerir Pesqueiro Hoje</button>
          <button type="button" class="agente-btn-rapido" data-pergunta="Analisa o meu Diário de Pesca e resume os padrões de capturas por lua, maré, arte e época.">📊 Analisar o Meu Diário</button>
          <button type="button" class="agente-btn-rapido" data-pergunta="Lê os lembretes da Memória Futura e prepara um plano prático para a próxima saída de pesca.">🔮 Plano para a Próxima Saída</button>
        </div>

        <div class="agente-input-wrap">
          <textarea id="agentePescaInput" rows="2" placeholder="Escreve uma pergunta (ex: Qual o melhor pesqueiro e isco para lula hoje?)"></textarea>
          <div class="agente-acoes-envio">
            <button type="button" id="btnEnviarAgentePesca" class="agente-btn-enviar">🚀 Perguntar à IA</button>
            <button type="button" id="btnCopiarIaExterna" class="agente-btn-copiar" title="Copiar para PocketPal AI ou Gemini">📋 Copiar Pergunta + Diário para IA</button>
          </div>
        </div>

        <div class="agente-resp-wrap">
          <span id="agentePescaNivelBadge" class="agente-nivel-badge" style="display:none;"></span>
          <div id="agentePescaResposta" class="agente-resposta">
            Escolhe um botão rápido acima ou escreve a tua pergunta. Em casa liga ao <b>VigilanteAI</b>; no mar ativa automaticamente o <b>Motor Offline</b>.
          </div>
        </div>
      </div>
    `;

    document.getElementById('app-container')?.appendChild(painel);

    document.getElementById('btnFecharAgentePesca').addEventListener('click', () => alternarPainel(false));
    document.getElementById('btnEnviarAgentePesca').addEventListener('click', () => {
      perguntarAgente(document.getElementById('agentePescaInput').value);
    });
    document.getElementById('btnCopiarIaExterna').addEventListener('click', copiarParaIaExterna);
    document.querySelectorAll('.agente-btn-rapido').forEach((btn) => {
      btn.addEventListener('click', () => perguntarAgente(btn.dataset.pergunta));
    });
  }

  function configurarDefinicoesVigilante() {
    const inp = document.getElementById('inputVigilanteAiUrl');
    const btnGuardar = document.getElementById('btnGuardarVigilanteAiUrl');
    if (!inp) return;
    inp.value = obterUrlVigilante();
    if (btnGuardar) {
      btnGuardar.addEventListener('click', () => {
        const salva = guardarUrlVigilante(inp.value);
        inp.value = salva;
        notificar('⚙️ Endereço do VigilanteAI guardado.');
      });
    }
    inp.addEventListener('change', () => guardarUrlVigilante(inp.value));
  }

  function alternarPainel(forcarEstado) {
    const painel = document.getElementById('agentePescaPainel');
    if (!painel) return;
    const abrir = typeof forcarEstado === 'boolean' ? forcarEstado : painel.style.display === 'none';

    if (abrir) {
      if (typeof window.alternarPastaEventos === 'function') window.alternarPastaEventos(false);
      if (window.DiarioPesca && typeof window.DiarioPesca.alternarPainel === 'function') {
        window.DiarioPesca.alternarPainel(false);
      }
      painel.style.display = 'flex';
    } else {
      painel.style.display = 'none';
    }
  }

  function inicializar() {
    construirPainelHtml();
    configurarDefinicoesVigilante();
  }

  window.AgentePescaUI = {
    alternarPainel,
    perguntarAgente,
    copiarParaIaExterna,
    obterUrlVigilante,
    guardarUrlVigilante
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inicializar);
  } else {
    inicializar();
  }
})();
