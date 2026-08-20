/* =============================================================
   IORD — Financeiro | financeiro-investimentos.js
   -------------------------------------------------------------
   Módulo autônomo da aba "Investimentos" (somente admin).
   Depende de:
     • Chart.js (carregado no HTML)
     • api.js   (window.Api)
     • auth.js  (window.IORDPermissions / window.IORDAuth)
     • Os IDs do financeiro.html (abas + tabela da aba Investimentos)

   Estratégia (espelha financeiro-saidas.js):
     – Escuta o clique na aba (fin-tab[data-tab="investimentos"])
       e só faz a primeira carga quando a aba é aberta.
     – Todos os filtros (período, destino, categoria, forma,
       busca) chamam reload() que rebusca KPIs + lista.
     – Modal de cadastro/edição será implementado em uma etapa
       futura — por enquanto o botão "Novo Investimento" fica
       sem ação (apenas KPIs + filtros + tabela).
     – Não altera nenhum módulo existente do financeiro.js.
============================================================= */

(function () {
  'use strict';

  /* ─────────────────────────────────────────────────────────
     PALETA / CONSTANTES
  ───────────────────────────────────────────────────────── */
  const CORES_PIZZA = [
    '#018093', '#01C6BF', '#F5A623', '#7B68EE',
    '#E05C5C', '#0E8F63', '#B27A0E',
  ];

  // Preenchidas dinamicamente via /investimentos/opcoes — fallback vazio até carregar
  let CATEGORIAS = [];
  let FORMAS = [];

  // Labels legíveis para cada value (geradas após carregar opções)
  const LABELS_CATEGORIA = {};
  const LABELS_FORMA = {};

  // Fallback de labels (usado até as opções reais do banco chegarem)
  const LABEL_MAP = {
    // categorias
    equipamento: 'Equipamento', imovel: 'Imóvel', reforma: 'Reforma',
    tecnologia: 'Tecnologia', marketing: 'Marketing', pessoal: 'Pessoal',
    clinica_odontologica: 'Clínica Odontológica', outros: 'Outros',
    // formas
    pix: 'PIX', dinheiro: 'Dinheiro', cartao: 'Cartão',
    transferencia: 'Transferência', boleto: 'Boleto', financiamento: 'Financiamento',
  };

  /* ─────────────────────────────────────────────────────────
     ESTADO LOCAL
  ───────────────────────────────────────────────────────── */
  const S = {
    initialized: false,         // primeira carga feita?
    pizzaChart: null,           // instância Chart.js
    radiologias: [],            // [{ id, nome }]
    isAdmin: false,
    radiologiaFixa: null,       // id para não-admin (defensivo — aba é admin-only)
    // filtros ativos
    periodo: 'mes_atual',
    customStart: null,
    customEnd: null,
    radiologiaId: null,         // null = todos os destinos
    categoria: '',
    forma: '',
    q: '',
    // dados em cache para export CSV
    _rows: [],
  };

  /* ─────────────────────────────────────────────────────────
     HELPERS
  ───────────────────────────────────────────────────────── */
  function fmt(val) {
    if (val === null || val === undefined) return 'R$ --';
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency', currency: 'BRL',
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(val);
  }

  function fmtDate(iso) {
    if (!iso) return '--';
    const [y, m, d] = String(iso).split(/[-T ]/);
    return `${d}/${m}/${y}`;
  }

  function today() {
    return new Date().toISOString().split('T')[0];
  }

  function labelCategoria(v) {
    return LABELS_CATEGORIA[v] || LABEL_MAP[v] || v || '--';
  }

  function labelForma(v) {
    return LABELS_FORMA[v] || LABEL_MAP[v] || v || '--';
  }

  function unmaskMoney(str) {
    return parseFloat(String(str).replace(/\./g, '').replace(',', '.')) || 0;
  }

  function maskMoney(num) {
    if (!num && num !== 0) return '';
    return new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(num);
  }

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, type = 'info') {
    let el = document.getElementById('iord-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'iord-toast';
      el.style.cssText = [
        'position:fixed', 'bottom:24px', 'right:24px', 'z-index:9999',
        'padding:12px 20px', 'border-radius:10px', 'font-size:0.8125rem',
        'font-weight:600', 'color:#fff',
        'box-shadow:0 8px 24px -6px rgba(19,39,43,.3)',
        'transition:opacity .3s,transform .3s', 'pointer-events:none',
        'max-width:320px', 'line-height:1.5',
      ].join(';');
      document.body.appendChild(el);
    }
    el.style.background = type === 'success' ? '#0E8F63'
      : type === 'error' ? '#C23B32' : '#273237';
    el.textContent = msg;
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
    }, 3200);
  }

  function _populateSelect(id, items, placeholderLabel) {
    const sel = document.getElementById(id);
    if (!sel) return;
    const currentVal = sel.value;
    sel.innerHTML = `<option value="">${placeholderLabel}</option>`;
    items.forEach(({ value, label }) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    });
    if (currentVal) sel.value = currentVal;
  }

  function buildFiltros() {
    // Se houver um intervalo personalizado ativo (customStart + customEnd),
    // o período enviado ao backend precisa ser 'custom' — independente do
    // valor que estiver selecionado no <select id="periodFilter">, que não
    // possui essa opção. Mesmo critério usado em financeiro.js (Visão Geral).
    const usandoRange = !!(S.customStart && S.customEnd);
    return {
      periodo: usandoRange ? 'custom' : S.periodo,
      dataInicio: usandoRange ? S.customStart : undefined,
      dataFim: usandoRange ? S.customEnd : undefined,
      radiologiaId: S.radiologiaId || undefined,
      categoria: S.categoria || undefined,
      formaPagamento: S.forma || undefined,
      q: S.q || undefined,
    };
  }

  /* ─────────────────────────────────────────────────────────
     PIZZA — gráfico por destino
  ───────────────────────────────────────────────────────── */
  function renderPizza(data) {
    const canvas = document.getElementById('investimentosDestinoChart');
    const legendEl = document.getElementById('investimentosDestinoLegend');
    if (!canvas) return;

    const items = (data || []).filter(i => i.valor > 0);

    if (S.pizzaChart) {
      S.pizzaChart.destroy();
      S.pizzaChart = null;
    }

    if (!items.length) {
      canvas.style.display = 'none';
      if (legendEl) legendEl.innerHTML = '<span style="color:var(--color-text-muted);font-size:.75rem">Sem dados</span>';
      return;
    }

    canvas.style.display = '';
    const labels = items.map(i => i.destino || '--');
    const values = items.map(i => i.valor);
    const cores = items.map((_, idx) => CORES_PIZZA[idx % CORES_PIZZA.length]);

    S.pizzaChart = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data: values,
          backgroundColor: cores,
          borderWidth: 2,
          borderColor: '#fff',
          hoverOffset: 4,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false,
            external: function (context) {
              let tooltipEl = document.getElementById('investimentos-chart-tooltip');
              if (!tooltipEl) {
                tooltipEl = document.createElement('div');
                tooltipEl.id = 'investimentos-chart-tooltip';
                tooltipEl.className = 'chartjs-tooltip';
                document.body.appendChild(tooltipEl);
              }

              const tooltipModel = context.tooltip;
              if (tooltipModel.opacity === 0) {
                tooltipEl.style.opacity = '0';
                return;
              }

              if (tooltipModel.body) {
                const idx = tooltipModel.dataPoints[0].dataIndex;
                const item = items[idx];

                tooltipEl.innerHTML = `
                  <div class="cjs-tooltip__inner">
                    <div class="cjs-tooltip__eyebrow">Destino</div>
                    <div class="cjs-tooltip__row-top">
                      <span class="cjs-tooltip__row-label">
                        <span class="cjs-tooltip__dot" style="background:${cores[idx]}"></span>
                        ${labels[idx]}
                      </span>
                      <span class="cjs-tooltip__row-value">${fmt(values[idx])}</span>
                    </div>
                    <div class="cjs-tooltip__bar-track">
                      <div class="cjs-tooltip__bar-fill" style="width: ${item?.percentual ?? 0}%; background:${cores[idx]}"></div>
                    </div>
                    <div class="cjs-tooltip__row-percent">${item?.percentual ?? 0}% do total investido</div>
                  </div>
                `;
              }

              const position = context.chart.canvas.getBoundingClientRect();
              tooltipEl.style.opacity = '1';
              tooltipEl.style.left = position.left + tooltipModel.caretX + 12 + 'px';
              tooltipEl.style.top = position.top + tooltipModel.caretY - 20 + 'px';
            }
          },
        },
      },
    });

    if (legendEl) {
      legendEl.innerHTML = items.map((item, i) => `
        <div class="saidas-pizza-leg-item">
          <span class="saidas-pizza-leg-left">
            <span class="saidas-pizza-leg-dot" style="background:${cores[i]}"></span>
            <span class="saidas-pizza-leg-label">${escHtml(item.destino || '--')}</span>
          </span>
          <span class="saidas-pizza-leg-val">${item.percentual ?? 0}%</span>
        </div>
      `).join('');
    }
  }

  /* ─────────────────────────────────────────────────────────
     KPIs
  ───────────────────────────────────────────────────────── */
  async function renderKPIs() {
    try {
      const res = await Api.getInvestimentosKPIs(buildFiltros());
      const d = res?.data || {};

      const totalEl = document.getElementById('kpiInvestimentosTotalVal');
      const totalCtx = document.getElementById('kpiInvestimentosTotalCtx');
      if (totalEl) totalEl.textContent = fmt(d.totalInvestimentos ?? 0);
      if (totalCtx) totalCtx.textContent = 'no período selecionado';

      const catEl = document.getElementById('kpiInvestimentosCategoriaVal');
      const catCtx = document.getElementById('kpiInvestimentosCategoriaCtx');
      if (d.maiorCategoria?.nome) {
        if (catEl) catEl.textContent = labelCategoria(d.maiorCategoria.nome);
        if (catCtx) catCtx.textContent = fmt(d.maiorCategoria.valor);
      } else {
        if (catEl) catEl.textContent = '--';
        if (catCtx) catCtx.textContent = 'sem dados';
      }

      renderPizza(d.porDestino || []);
      renderFormaMiniList(d.porFormaPagamento || []);

    } catch (err) {
      console.error('[Investimentos] KPIs:', err);
    }
  }

  /* ─────────────────────────────────────────────────────────
     MINI-LISTA — formas de pagamento (Card 1 - Total Investido)
  ───────────────────────────────────────────────────────── */
  function renderFormaMiniList(data) {
    const el = document.getElementById('investimentosFormaMiniList');
    if (!el) return;

    const items = (data || []).filter(i => i.valor > 0);

    if (!items.length) {
      el.innerHTML = '';
      return;
    }

    el.innerHTML = items.map((item, i) => `
      <div class="investimentos-forma-item">
        <span class="investimentos-forma-item__left">
          <span class="investimentos-forma-item__dot" style="background:${CORES_PIZZA[i % CORES_PIZZA.length]}"></span>
          <span class="investimentos-forma-item__label">${escHtml(labelForma(item.forma))}</span>
        </span>
        <span class="investimentos-forma-item__val">${fmt(item.valor)}</span>
      </div>
    `).join('');
  }

  /* ─────────────────────────────────────────────────────────
     TABELA
  ───────────────────────────────────────────────────────── */
  function renderTabela(rows) {
    S._rows = rows;
    const tbody = document.getElementById('investimentosTableBody');
    const hint = document.getElementById('investimentosTableHint');
    if (!tbody) return;

    if (hint) hint.textContent = `${rows.length} registro${rows.length !== 1 ? 's' : ''} encontrado${rows.length !== 1 ? 's' : ''}`;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="data-table__empty">Nenhum investimento encontrado para os filtros selecionados.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map(r => {
      const catBadge = `<span class="tag-category">${labelCategoria(r.categoria)}</span>`;
      const formaBadge = `<span class="tag-payment">${labelForma(r.formaPagamento)}</span>`;
      const destinoNome = r.radiologiaNome || r.radiologiaId || '--';
      return `
        <tr>
          <td class="data-table__date">${fmtDate(r.dataInvestimento)}</td>
          <td class="saidas-desc-cell" title="${escHtml(r.descricao)}">${escHtml(r.descricao)}</td>
          <td>${catBadge}</td>
          <td class="data-table__num saidas-valor-cell">${fmt(r.valor)}</td>
          <td>${formaBadge}</td>
          <td class="saidas-radio-cell">${escHtml(destinoNome)}</td>
          <td class="data-table__action">
            <div class="tbl-actions">
              <button type="button" class="tbl-action-btn tbl-action-btn--edit"
                data-investimento-edit="${r.id}" title="Editar investimento"
                aria-label="Editar investimento">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                  <path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"
                    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                  <path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"
                    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </button>
              <button type="button" class="tbl-action-btn tbl-action-btn--delete"
                data-investimento-del="${r.id}" title="Excluir investimento"
                aria-label="Excluir investimento">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
                  <polyline points="3 6 5 6 21 6" stroke="currentColor" stroke-width="2"
                    stroke-linecap="round" stroke-linejoin="round"/>
                  <path d="M19 6l-1 14H6L5 6M10 11v6M14 11v6M9 6V4h6v2"
                    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </button>
            </div>
          </td>
        </tr>`;
    }).join('');

    // delegação de eventos na tabela
    // Obs: os handlers de edição abrirão o modal quando ele for implementado.
    tbody.querySelectorAll('[data-investimento-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.investimentoEdit);
        const row = S._rows.find(r => r.id === id);
        if (row) {
          Modal.open(row);
        }
      });
    });
    tbody.querySelectorAll('[data-investimento-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.investimentoDel);
        confirmDelete(id);
      });
    });
  }

  /* ─────────────────────────────────────────────────────────
     RELOAD principal (KPIs + tabela)
  ───────────────────────────────────────────────────────── */
  async function reload() {
    const [, res] = await Promise.allSettled([
      renderKPIs(),
      Api.getInvestimentos(buildFiltros()),
    ]);

    const rows = res.status === 'fulfilled'
      ? (res.value?.data || [])
      : [];

    if (res.status === 'rejected') {
      console.error('[Investimentos] getInvestimentos:', res.reason);
    }

    renderTabela(rows);
  }

  /* ─────────────────────────────────────────────────────────
     DELETE com confirmação
  ───────────────────────────────────────────────────────── */
  /* Modal de confirmação de exclusão (inline, sem window.confirm) */
  const DeleteConfirm = (() => {
    let _resolveCallback = null;

    function getOrCreate() {
      let el = document.getElementById('investimentosDeleteConfirm');
      if (el) return el;
      el = document.createElement('div');
      el.id = 'investimentosDeleteConfirm';
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('role', 'dialog');
      el.style.cssText = [
        'display:none', 'position:fixed', 'inset:0', 'z-index:10000',
        'align-items:center', 'justify-content:center',
        'background:rgba(19,39,43,.45)', 'backdrop-filter:blur(2px)',
      ].join(';');
      el.innerHTML = `
        <div style="
          background:var(--color-surface,#fff);
          border-radius:14px;
          padding:28px 28px 22px;
          max-width:340px;
          width:calc(100% - 32px);
          box-shadow:0 20px 60px -10px rgba(19,39,43,.28);
          text-align:center;
        ">
          <div style="
            width:44px;height:44px;border-radius:50%;
            background:#FEE2E2;display:flex;align-items:center;
            justify-content:center;margin:0 auto 14px;
          ">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <polyline points="3 6 5 6 21 6" stroke="#C23B32" stroke-width="2" stroke-linecap="round"/>
              <path d="M19 6l-1 14H6L5 6M10 11v6M14 11v6M9 6V4h6v2" stroke="#C23B32" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </div>
          <p style="font-size:.9375rem;font-weight:600;color:var(--color-text,#13272B);margin:0 0 6px">
            Excluir investimento?
          </p>
          <p style="font-size:.8125rem;color:var(--color-text-muted,#6B7B7F);margin:0 0 22px;line-height:1.5">
            Esta ação não pode ser desfeita.
          </p>
          <div style="display:flex;gap:10px;justify-content:center;">
            <button id="investimentosDeleteCancel" style="
              flex:1;padding:9px 0;border-radius:8px;font-size:.8125rem;
              font-weight:600;cursor:pointer;border:1.5px solid var(--color-border,#E2E8EC);
              background:transparent;color:var(--color-text,#13272B);
            ">Cancelar</button>
            <button id="investimentosDeleteOk" style="
              flex:1;padding:9px 0;border-radius:8px;font-size:.8125rem;
              font-weight:600;cursor:pointer;border:none;
              background:#C23B32;color:#fff;
            ">Excluir</button>
          </div>
        </div>`;
      document.body.appendChild(el);

      document.getElementById('investimentosDeleteCancel').addEventListener('click', () => resolve(false));
      document.getElementById('investimentosDeleteOk').addEventListener('click', () => resolve(true));
      el.addEventListener('click', e => { if (e.target === el) resolve(false); });
      return el;
    }

    function resolve(confirmed) {
      getOrCreate().style.display = 'none';
      if (_resolveCallback) { _resolveCallback(confirmed); _resolveCallback = null; }
    }

    function ask() {
      return new Promise(res => {
        _resolveCallback = res;
        const el = getOrCreate();
        el.style.display = 'flex';
      });
    }

    return { ask };
  })();

  async function confirmDelete(id) {
    const okConfirm = await DeleteConfirm.ask();
    if (!okConfirm) return;
    try {
      await Api.deleteInvestimento(id);
      toast('Investimento excluído com sucesso.', 'success');
      reload();
    } catch (err) {
      toast('Erro ao excluir investimento. Tente novamente.', 'error');
      console.error('[Investimentos] delete:', err);
    }
  }

  /* ─────────────────────────────────────────────────────────
     MODAL
  ───────────────────────────────────────────────────────── */
  const Modal = (() => {
    function el(id) { return document.getElementById(id); }

    function applyMoneyMask(input) {
      input.addEventListener('input', () => {
        const raw = input.value.replace(/\D/g, '') || '0';
        const num = parseInt(raw, 10) / 100;
        input.value = num === 0 ? '' : maskMoney(num);
      });
    }

    function populateDestinoSelect() {
      const sel = el('investimentoDestino');
      if (!sel) return;
      sel.innerHTML = '';
      if (S.isAdmin) {
        S.radiologias.forEach(r => {
          const opt = document.createElement('option');
          opt.value = r.id;
          opt.textContent = r.nome;
          sel.appendChild(opt);
        });
        sel.disabled = false;
      } else {
        const r = S.radiologias.find(x => x.id === S.radiologiaFixa) || { id: S.radiologiaFixa, nome: S.radiologiaFixa };
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = r.nome;
        sel.appendChild(opt);
        sel.disabled = true;
      }
    }

    function open(row) {
      const isEdit = !!row;
      el('modalInvestimentoTitle').textContent = isEdit ? 'Editar Investimento' : 'Novo Investimento';
      el('investimentoEditId').value = isEdit ? row.id : '';

      // campos
      el('investimentoData').value = isEdit ? String(row.dataInvestimento).split('T')[0] : today();
      el('investimentoDescricao').value = isEdit ? (row.descricao || '') : '';
      el('investimentoCategoria').value = isEdit ? (row.categoria || '') : '';
      el('investimentoForma').value = isEdit ? (row.formaPagamento || '') : '';
      el('investimentoValor').value = isEdit ? maskMoney(row.valor) : '';
      el('investimentoObservacao').value = isEdit ? (row.observacao || '') : '';

      populateDestinoSelect();
      if (isEdit && S.isAdmin) {
        el('investimentoDestino').value = row.radiologiaId || '';
      }

      // preview
      const prev = el('investimentoModalPreview');
      if (prev) prev.hidden = true;

      const backdrop = el('modalInvestimentoBackdrop');
      backdrop.hidden = false;
      backdrop.removeAttribute('aria-hidden');
      el('investimentoData').focus();
    }

    function close() {
      const backdrop = el('modalInvestimentoBackdrop');
      if (backdrop) { backdrop.hidden = true; backdrop.setAttribute('aria-hidden', 'true'); }
    }

    async function save() {
      // validação
      const data = el('investimentoData').value;
      const desc = el('investimentoDescricao').value.trim();
      const cat = el('investimentoCategoria').value;
      const forma = el('investimentoForma').value;
      const valStr = el('investimentoValor').value;
      const obs = el('investimentoObservacao').value.trim();
      const radioId = el('investimentoDestino').value;
      const editId = el('investimentoEditId').value;
      const valor = unmaskMoney(valStr);

      if (!data || !desc || !cat || !forma || !valor || !radioId) {
        toast('Preencha todos os campos obrigatórios.', 'error');
        return;
      }

      const payload = {
        radiologiaId: radioId,
        dataInvestimento: data,
        descricao: desc,
        categoria: cat,
        valor: valor,
        formaPagamento: forma,
        observacao: obs || undefined,
      };

      const confirmBtn = el('modalInvestimentoConfirm');
      if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = 'Salvando...'; }

      try {
        if (editId) {
          await Api.updateInvestimento(Number(editId), payload);
          toast('Investimento atualizado com sucesso.', 'success');
        } else {
          await Api.postInvestimento(payload);
          toast('Investimento cadastrado com sucesso.', 'success');
        }
        close();
        reload();
      } catch (err) {
        toast('Erro ao salvar investimento. Tente novamente.', 'error');
        console.error('[Investimentos] save:', err);
      } finally {
        if (confirmBtn) {
          confirmBtn.disabled = false;
          confirmBtn.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2"
                stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            Salvar Investimento`;
        }
      }
    }

    function bind() {
      const backdrop = el('modalInvestimentoBackdrop');
      if (!backdrop) return;

      el('modalInvestimentoClose')?.addEventListener('click', close);
      el('modalInvestimentoCancel')?.addEventListener('click', close);
      el('modalInvestimentoConfirm')?.addEventListener('click', save);
      backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

      const valorInput = el('investimentoValor');
      if (valorInput) applyMoneyMask(valorInput);

      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !backdrop.hidden) close();
      });
    }

    return { open, close, bind };
  })();

  /* ─────────────────────────────────────────────────────────
     EXPORT CSV
  ───────────────────────────────────────────────────────── */
  function exportCSV() {
    if (!S._rows.length) { toast('Nenhum dado para exportar.', 'info'); return; }

    const header = ['Data', 'Descrição', 'Categoria', 'Valor', 'Tipo de Pagamento', 'Destino', 'Observação'];
    const lines = S._rows.map(r => [
      fmtDate(r.dataInvestimento),
      `"${(r.descricao || '').replace(/"/g, '""')}"`,
      labelCategoria(r.categoria),
      String(r.valor).replace('.', ','),
      labelForma(r.formaPagamento),
      r.radiologiaNome || r.radiologiaId || '',
      `"${(r.observacao || '').replace(/"/g, '""')}"`,
    ].join(';'));

    const csv = [header.join(';'), ...lines].join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `investimentos_${today()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ─────────────────────────────────────────────────────────
     SINCRONIZA RADIOLOGIA GLOBAL (pills do financeiro.js)
  ───────────────────────────────────────────────────────── */
  function _syncRadiologiaGlobal() {
    const activePill = document.querySelector('#radiologyFilters .pill.is-active[data-radio]');
    if (!activePill) return;
    const val = activePill.dataset.radio;
    S.radiologiaId = (val === 'all' || val === '') ? null : val;
  }

  /* ─────────────────────────────────────────────────────────
     FILTROS DA ABA (destino, categoria, forma, busca)
  ───────────────────────────────────────────────────────── */
  function initFiltrosAba() {
    // Radiologia / Destino
    const destSel = document.getElementById('investimentosDestinoFilter');
    if (destSel) {
      destSel.innerHTML = '<option value="">Todos</option>';
      S.radiologias.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = r.nome;
        destSel.appendChild(opt);
      });
      destSel.addEventListener('change', () => {
        S.radiologiaId = destSel.value || null;
        reload();
      });
    }

    // Categoria
    document.getElementById('investimentosCategoriaFilter')?.addEventListener('change', e => {
      S.categoria = e.target.value;
      reload();
    });

    // Forma de pgto
    document.getElementById('investimentosFormaFilter')?.addEventListener('change', e => {
      S.forma = e.target.value;
      reload();
    });

    // Busca — debounce 400ms
    let searchTimer;
    document.getElementById('investimentosSearch')?.addEventListener('input', e => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        S.q = e.target.value.trim();
        reload();
      }, 400);
    });

    // Exportar CSV
    document.getElementById('btnExportInvestimentos')?.addEventListener('click', exportCSV);

    // Botão "Novo Investimento"
    document.getElementById('btnNovoInvestimento')?.addEventListener('click', () => {
      Modal.open(null);
    });
  }

  /* ─────────────────────────────────────────────────────────
     SINCRONIZA COM FILTRO DE PERÍODO GLOBAL
     (ouve o select #periodFilter do financeiro.js)
  ───────────────────────────────────────────────────────── */
  function syncPeriodo() {
    const periodoSel = document.getElementById('periodFilter');

    // NOTA: tanto o <select id="periodFilter"> quanto o botão
    // #applyCustomRange são globais e já têm listeners no financeiro.js,
    // que atualizam o State global e disparam onFiltersChange() →
    // InvestimentosModule.onFiltersChange(). Registrar listeners próprios
    // aqui para os mesmos elementos causava dois reload() concorrentes no
    // mesmo clique/troca (race condition): a tela mostrava o filtro novo
    // por um instante e "voltava" para o antigo, dependendo de qual
    // resposta HTTP chegava por último. Por isso este módulo não escuta
    // mais 'change'/'click' nesses elementos — ele apenas lê o valor atual
    // do select (abaixo) e dos inputs de data (_syncPeriodoCustomGlobal)
    // sempre que onFiltersChange() é chamado.

    // Estado inicial: reflete o valor atual do select global.
    S.periodo = periodoSel?.value || 'mes_atual';
  }

  // Lê o intervalo personalizado direto dos inputs do DOM (fonte única de
  // verdade — evita depender de um segundo listener no botão Aplicar).
  function _syncPeriodoCustomGlobal() {
    const customStart = document.getElementById('customStart');
    const customEnd = document.getElementById('customEnd');
    const start = customStart?.value || '';
    const end = customEnd?.value || '';
    if (start && end && end >= start) {
      S.customStart = start;
      S.customEnd = end;
    } else {
      S.customStart = null;
      S.customEnd = null;
    }
  }

  /* ─────────────────────────────────────────────────────────
     HOOK NA ABA — carrega ao clicar em "Investimentos"
  ───────────────────────────────────────────────────────── */
  function hookTab() {
    const tabBtn = document.querySelector('.fin-tab[data-tab="investimentos"]');
    if (!tabBtn) return;

    tabBtn.addEventListener('click', () => {
      S.initialized = true;
      // Só sincroniza S.periodo com o <select> se não houver um intervalo
      // personalizado ativo — senão o range aplicado seria perdido ao
      // reabrir a aba (buildFiltros() já decide 'custom' quando necessário).
      if (!(S.customStart && S.customEnd)) {
        S.periodo = document.getElementById('periodFilter')?.value || 'mes_atual';
        // Cobre o caso do usuário aplicar um período personalizado antes de
        // ter aberto a aba Investimentos pela primeira vez (onFiltersChange
        // era ignorado enquanto !S.initialized).
        _syncPeriodoCustomGlobal();
      }
      _syncRadiologiaGlobal();
      reload();
    });
  }

  /* ─────────────────────────────────────────────────────────
     BOOTSTRAP
  ───────────────────────────────────────────────────────── */
  async function init() {
    try { window.IORDAuth?.requireLogin(); } catch (_) { }

    // A aba Investimentos é exclusiva de admin. Se o usuário não for
    // admin, a aba nem deveria estar visível — mas por segurança,
    // se o botão existir no DOM, ele é removido para não-admin.
    S.isAdmin = typeof IORDPermissions !== 'undefined'
      ? IORDPermissions.isAdmin()
      : true;

    if (!S.isAdmin) {
      document.querySelector('.fin-tab[data-tab="investimentos"]')?.remove();
      return; // não inicializa o restante do módulo para não-admin
    }

    // Carrega lista de radiologias (mesmo padrão do módulo Saídas)
    try {
      const res = await Api.getRadiologias();
      const lista = res?.data || [];
      S.radiologias = lista.filter(r => r.id !== 'all');
    } catch (err) {
      console.warn('[Investimentos] Não foi possível carregar radiologias:', err);
    }

    // Carrega ENUMs reais do banco (categoria / forma de pagamento)
    try {
      const ops = await Api.getInvestimentosOpcoes();
      const d = ops?.data || {};

      CATEGORIAS = (d.categorias || []).map(v => ({ value: v, label: LABEL_MAP[v] || v }));
      FORMAS = (d.formasPagamento || []).map(v => ({ value: v, label: LABEL_MAP[v] || v }));

      CATEGORIAS.forEach(c => { LABELS_CATEGORIA[c.value] = c.label; });
      FORMAS.forEach(f => { LABELS_FORMA[f.value] = f.label; });

      _populateSelect('investimentosCategoriaFilter', CATEGORIAS, 'Todas as categorias');
      _populateSelect('investimentosFormaFilter', FORMAS, 'Todas as formas');

      // Popula os <select> do modal de cadastro
      _populateSelect('investimentoCategoria', CATEGORIAS, 'Selecione...');
      _populateSelect('investimentoForma', FORMAS, 'Selecione...');

    } catch (err) {
      console.warn('[Investimentos] Não foi possível carregar opções de ENUM:', err);
    }

    // Sincroniza filtro de período com o select global
    syncPeriodo();

    // Inicializa filtros da aba
    initFiltrosAba();

    // Binda modal
    Modal.bind();

    // Hookea a aba
    hookTab();
  }

  // Expõe callback para o financeiro.js notificar mudança de filtro global
  window.InvestimentosModule = {
    onFiltersChange() {
      if (!S.initialized) return; // aba ainda não foi aberta, ignora
      S.periodo = document.getElementById('periodFilter')?.value || 'mes_atual';
      _syncRadiologiaGlobal();
      _syncPeriodoCustomGlobal();
      reload();
    },
  };

  // Aguarda DOM
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();