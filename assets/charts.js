// Charts for the dashboard, drawn with d3. Every chart sizes itself to its box.
window.GFCharts = (() => {
  'use strict';
  const d3 = window.d3;
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const fmtMonth = d3.utcFormat("%b");
  const fmtMonthYear = d3.utcFormat("%b '%y");
  const fmtDay = d3.utcFormat('%b %-d, %Y');

  function tipFor(el) {
    const tip = document.createElement('div');
    tip.className = 'tip';
    tip.hidden = true;
    el.append(tip);
    return {
      show(lines, x, y) {
        tip.replaceChildren(...lines.map((t, i) => { const d = document.createElement('div'); if (i) d.className = 'tip-sub'; d.textContent = t; return d; }));
        tip.hidden = false;
        const w = tip.offsetWidth, W = el.clientWidth;
        tip.style.left = Math.max(0, Math.min(W - w, x - w / 2)) + 'px';
        tip.style.top = (y + 12) + 'px';
      },
      hide() { tip.hidden = true; },
    };
  }

  function empty(el, text) {
    el.replaceChildren();
    const p = document.createElement('p'); p.className = 'chart-empty'; p.textContent = text; el.append(p);
  }

  function textWidth(svg, labels, size) {
    const g = svg.append('g');
    let w = 0;
    labels.forEach((l) => { const t = g.append('text').style('font-size', size).text(l); w = Math.max(w, t.node().getComputedTextLength()); });
    g.remove();
    return Math.ceil(w);
  }

  // Dot strip: deadlines over the next 12 months, one lane per area.
  function timeline(el, points, colorOf, today) {
    el.replaceChildren();
    const start = today, end = d3.utcMonth.offset(today, 12);
    const pts = points.filter((p) => p.date >= start && p.date <= end);
    if (!pts.length) return empty(el, 'No dated deadlines in the next 12 months.');
    const lanes = Array.from(new Set(pts.map((p) => p.area)));
    const W = Math.max(280, el.clientWidth);
    const narrow = W < 520;
    const svg = d3.select(el).append('svg').attr('role', 'img')
      .attr('aria-label', `${pts.length} deadlines over the next 12 months across ${lanes.length} research areas`);
    const left = textWidth(svg, lanes, '12px') + 12;
    const m = { top: 6, right: 14, bottom: 26, left };
    const laneH = 38, H = m.top + m.bottom + lanes.length * laneH;
    svg.attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H);
    const x = d3.scaleUtc().domain([start, end]).range([m.left, W - m.right]);
    const y = d3.scaleBand().domain(lanes).range([m.top, H - m.bottom]);
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.bottom})`)
      .call(d3.axisBottom(x).ticks(d3.utcMonth.every(narrow ? 3 : 2)).tickFormat(fmtMonthYear).tickSizeOuter(0));
    const todayX = x(today);
    svg.append('line').attr('x1', todayX).attr('x2', todayX).attr('y1', m.top).attr('y2', H - m.bottom).attr('class', 'ref');
    lanes.forEach((l) => {
      const cy = y(l) + y.bandwidth() / 2;
      svg.append('line').attr('x1', m.left).attr('x2', W - m.right).attr('y1', cy).attr('y2', cy).attr('class', 'grid');
      svg.append('text').attr('x', m.left - 8).attr('y', cy).attr('dy', '0.35em').attr('text-anchor', 'end').attr('class', 'lbl').text(l);
    });
    const tip = tipFor(el);
    const show = (ev, p) => tip.show([p.name, `${fmtDay(p.date)} · ${p.days} day${p.days === 1 ? '' : 's'} left`, p.funder || ''],
      x(p.date), y(p.area) + y.bandwidth() / 2);
    svg.append('g').selectAll('circle').data(pts).join('circle')
      .attr('cx', (p) => x(p.date)).attr('cy', (p) => y(p.area) + y.bandwidth() / 2)
      .attr('r', narrow ? 7 : 6).attr('class', 'dot')
      .style('fill', (p) => p.days < 30 ? css('--bad') : colorOf(p.area))
      .on('mouseenter', show).on('click', show).on('mouseleave', () => tip.hide());
  }

  // Stacked columns: deadlines per month, by area.
  function months(el, legendEl, points, areas, colorOf, today) {
    el.replaceChildren(); legendEl.replaceChildren();
    const start = d3.utcMonth.floor(today);
    const monthsList = d3.utcMonths(start, d3.utcMonth.offset(start, 12));
    const keys = areas.filter((a) => points.some((p) => p.area === a));
    if (!points.length || !keys.length) return empty(el, 'No dated deadlines in the next 12 months.');
    const rows = monthsList.map((m) => {
      const r = { month: m };
      keys.forEach((k) => { r[k] = points.filter((p) => p.area === k && +d3.utcMonth.floor(p.date) === +m).length; });
      return r;
    });
    const W = Math.max(260, el.clientWidth), H = 200;
    const m = { top: 10, right: 6, bottom: 24, left: 24 };
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H)
      .attr('role', 'img').attr('aria-label', 'Number of open-call deadlines in each of the next 12 months, stacked by research area');
    const x = d3.scaleBand().domain(monthsList).range([m.left, W - m.right]).padding(0.25);
    const max = d3.max(rows, (r) => d3.sum(keys, (k) => r[k])) || 1;
    const y = d3.scaleLinear().domain([0, Math.max(2, max)]).nice().range([H - m.bottom, m.top]);
    svg.append('g').attr('class', 'axis').attr('transform', `translate(${m.left},0)`)
      .call(d3.axisLeft(y).ticks(Math.min(4, y.domain()[1])).tickFormat(d3.format('d')).tickSize(-(W - m.left - m.right)))
      .call((g) => g.select('.domain').remove()).call((g) => g.selectAll('line').attr('class', 'grid'));
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.bottom})`)
      .call(d3.axisBottom(x).tickFormat((d, i) => (W < 420 && i % 2) ? '' : fmtMonth(d)).tickSizeOuter(0));
    const tip = tipFor(el);
    const series = d3.stack().keys(keys)(rows);
    svg.append('g').selectAll('g').data(series).join('g').style('fill', (s) => colorOf(s.key))
      .selectAll('rect').data((s) => s.map((d) => Object.assign(d, { key: s.key }))).join('rect')
      .attr('x', (d) => x(d.data.month)).attr('width', x.bandwidth())
      .attr('y', (d) => y(d[1])).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1])))
      .on('mouseenter click', (ev, d) => {
        const total = d3.sum(keys, (k) => d.data[k]);
        tip.show([`${fmtMonthYear(d.data.month)}: ${total} deadline${total === 1 ? '' : 's'}`,
          ...keys.filter((k) => d.data[k]).map((k) => `${k}: ${d.data[k]}`)], x(d.data.month) + x.bandwidth() / 2, y(d[1]));
      })
      .on('mouseleave', () => tip.hide());
    keys.forEach((k) => {
      const s = document.createElement('span'); s.className = 'lg';
      const sw = document.createElement('i'); sw.style.background = colorOf(k);
      s.append(sw, document.createTextNode(k)); legendEl.append(s);
    });
  }

  // Horizontal bars with the value printed at the end.
  function hbars(el, rows, opts = {}) {
    el.replaceChildren();
    if (!rows.length) return empty(el, opts.empty || 'Nothing to show yet.');
    const W = Math.max(240, el.clientWidth);
    const svg = d3.select(el).append('svg').attr('role', 'img').attr('aria-label', opts.label || 'Bar chart');
    const maxLabel = W < 400 ? 18 : 30;
    const lab = (s) => s.length > maxLabel ? s.slice(0, maxLabel - 1) + '…' : s;
    const left = textWidth(svg, rows.map((r) => lab(r.label)), '12px') + 10;
    const barH = 22, gap = 8, m = { top: 2, right: 34, bottom: 2, left };
    const H = m.top + m.bottom + rows.length * (barH + gap) - gap;
    svg.attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H);
    const x = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.value) || 1]).range([m.left, W - m.right]);
    const g = svg.selectAll('g.row').data(rows).join('g').attr('class', 'row')
      .attr('transform', (r, i) => `translate(0,${m.top + i * (barH + gap)})`);
    g.append('title').text((r) => `${r.label}: ${r.value}`);
    g.append('text').attr('x', m.left - 8).attr('y', barH / 2).attr('dy', '0.35em').attr('text-anchor', 'end').attr('class', 'lbl').text((r) => lab(r.label));
    g.append('rect').attr('x', m.left).attr('y', 0).attr('height', barH).attr('rx', 4)
      .attr('width', (r) => Math.max(2, x(r.value) - m.left)).style('fill', (r) => r.color || css('--c1'));
    g.append('text').attr('x', (r) => x(r.value) + 6).attr('y', barH / 2).attr('dy', '0.35em').attr('class', 'val').text((r) => r.value);
  }

  // Funnel: one centered bar per stage, width by count.
  function funnel(el, stages) {
    el.replaceChildren();
    if (!d3.sum(stages, (s) => s.value)) return empty(el, 'Mark grants as Interested on the Grants tab to start your pipeline.');
    const W = Math.max(240, el.clientWidth), barH = 34, gap = 6;
    const H = stages.length * (barH + gap) - gap;
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H)
      .attr('role', 'img').attr('aria-label', 'Pipeline: ' + stages.map((s) => `${s.label} ${s.value}`).join(', '));
    const max = d3.max(stages, (s) => s.value) || 1;
    const minW = 110;
    stages.forEach((s, i) => {
      const w = minW + (W - minW) * (s.value / max);
      const g = svg.append('g').attr('transform', `translate(${(W - w) / 2},${i * (barH + gap)})`);
      g.append('rect').attr('width', w).attr('height', barH).attr('rx', 6).style('fill', s.color).style('opacity', s.value ? 1 : 0.35);
      g.append('text').attr('x', w / 2).attr('y', barH / 2).attr('dy', '0.35em').attr('text-anchor', 'middle').attr('class', 'funnel-lbl')
        .text(`${s.label} · ${s.value}`);
    });
  }

  // Columns: new grants found per weekly run.
  function weekly(el, runs) {
    el.replaceChildren();
    const rows = runs.filter((r) => r.finished_at).slice(-12);
    if (!rows.length) return empty(el, 'No weekly searches yet. Run "Weekly grant search" once from GitHub Actions.');
    const W = Math.max(240, el.clientWidth), H = 180, m = { top: 18, right: 6, bottom: 24, left: 6 };
    const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', W).attr('height', H)
      .attr('role', 'img').attr('aria-label', 'New grants found in each of the last weekly searches');
    const dates = rows.map((r) => new Date(r.started_at));
    const x = d3.scaleBand().domain(d3.range(rows.length)).range([m.left, W - m.right]).padding(0.3);
    const y = d3.scaleLinear().domain([0, Math.max(3, d3.max(rows, (r) => r.new_grants || 0))]).range([H - m.bottom, m.top]);
    const fmt = d3.timeFormat('%b %-d');
    svg.append('g').attr('class', 'axis').attr('transform', `translate(0,${H - m.bottom})`)
      .call(d3.axisBottom(x).tickFormat((i) => (rows.length > 6 && W < 420 && i % 2) ? '' : fmt(dates[i])).tickSizeOuter(0));
    const g = svg.selectAll('g.col').data(rows).join('g').attr('class', 'col');
    g.append('rect').attr('x', (r, i) => x(i)).attr('width', x.bandwidth())
      .attr('y', (r) => y(r.new_grants || 0)).attr('height', (r) => Math.max(1, y(0) - y(r.new_grants || 0)))
      .attr('rx', 3).style('fill', (r) => r.ok === false ? css('--bad') : css('--c1'));
    g.append('text').attr('x', (r, i) => x(i) + x.bandwidth() / 2).attr('y', (r) => y(r.new_grants || 0) - 4)
      .attr('text-anchor', 'middle').attr('class', 'val').text((r) => r.ok === false ? '!' : (r.new_grants || 0));
  }

  return { timeline, months, hbars, funnel, weekly };
})();
