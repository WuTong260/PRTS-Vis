/**
 * Threat Card v2 Enhancer & Session Threat Counter Updater
 * Upgrades rendered `<h3>[THREAT] ...</h3>` blocks into tactical dossier cards safely via DOM APIs.
 * @module js/ui/threatCard
 */

function detectSeverity(text) {
  if (/\bcritical\b|最高危|严重/i.test(text)) return 'critical';
  if (/\bhigh\b|高危/i.test(text)) return 'high';
  if (/\bmedium\b|中危|warning/i.test(text)) return 'medium';
  if (/\blow\b|低危/i.test(text)) return 'low';
  return 'info';
}

/**
 * Transform any `<h3>[THREAT] ...</h3>` sections inside a sanitized message container
 * into structured Tactical Dossier Cards (DOM-based, zero innerHTML re-injection).
 * @param {HTMLElement} container
 */
export function enhanceThreatCards(container) {
  const headings = Array.from(container.querySelectorAll('h3')).filter((h) =>
    /\[THREAT\]/i.test(h.textContent || '')
  );
  if (headings.length === 0) return;

  for (const h3 of headings) {
    // Collect sibling elements until the next h2/h3/hr
    const bodyNodes = [];
    let cursor = h3.nextSibling;
    while (cursor) {
      if (cursor.nodeType === 1 && /^(H1|H2|H3|HR)$/i.test(cursor.tagName)) break;
      const next = cursor.nextSibling;
      bodyNodes.push(cursor);
      cursor = next;
    }

    const combinedText = `${h3.textContent} ${bodyNodes.map((n) => n.textContent || '').join(' ')}`;
    const level = detectSeverity(combinedText);
    const isOnline = /\[DATA_SOURCE:\s*ONLINE\]/i.test(combinedText);

    const card = document.createElement('div');
    card.className = `threat-card level-${level} entered`;

    const header = document.createElement('div');
    header.className = 'card-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'threat-title-group';

    const dot = document.createElement('span');
    dot.className = 'pulse-dot';

    const sevBadge = document.createElement('span');
    sevBadge.className = 'sev-badge';
    sevBadge.textContent = level.toUpperCase();

    const titleText = document.createElement('span');
    titleText.textContent = (h3.textContent || '').replace(/\[THREAT\]\s*/i, '').trim();

    titleGroup.appendChild(dot);
    titleGroup.appendChild(sevBadge);
    titleGroup.appendChild(titleText);
    header.appendChild(titleGroup);

    const srcBadge = document.createElement('span');
    srcBadge.className = 'source-badge';
    srcBadge.textContent = isOnline ? 'SRC: ONLINE' : 'SRC: LOCAL';
    header.appendChild(srcBadge);

    const body = document.createElement('div');
    body.className = 'card-body';
    for (const node of bodyNodes) {
      body.appendChild(node);
    }

    card.appendChild(header);
    card.appendChild(body);
    h3.replaceWith(card);
  }
}

/**
 * Update the top threat summary bar counters from structured findings.
 * @param {Array<{severity?: string}>} findings
 */
export function updateThreatCounters(findings = []) {
  const counts = { crit: 0, high: 0, med: 0, low: 0 };
  for (const f of findings) {
    const s = String(f.severity || 'INFO').toUpperCase();
    if (s === 'CRITICAL') counts.crit++;
    else if (s === 'HIGH') counts.high++;
    else if (s === 'MEDIUM') counts.med++;
    else counts.low++;
  }
  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  set('cnt-crit', counts.crit);
  set('cnt-high', counts.high);
  set('cnt-med', counts.med);
  set('cnt-low', counts.low);

  const bar = document.getElementById('threat-summary-bar');
  if (bar) {
    const total = counts.crit + counts.high + counts.med + counts.low;
    bar.classList.toggle('is-empty', total === 0);
  }
}
