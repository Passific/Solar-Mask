/**
 * solar-mask-card — Lovelace custom card
 * solar_mask integration — github.com/38decibel/solar_mask
 */

class SolarMaskCard extends HTMLElement {

  setConfig(config) {
    this._config = config;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.innerHTML = `
        <style>
          :host { display: block; }
          ha-card { padding: 12px 16px 16px; box-sizing: border-box; }
          .card-header {
            font-size: 1.1em; font-weight: 500;
            color: var(--primary-text-color); padding-bottom: 8px;
          }
          #chart-container { width: 100%; }
          #chart-container svg { width: 100%; display: block; }
          .legend {
            display: flex; flex-wrap: wrap; gap: 6px 14px;
            margin-top: 8px; font-size: 0.78em;
            color: var(--secondary-text-color);
          }
          .legend-item { display: flex; align-items: center; gap: 5px; }
          .info-bar {
            display: flex; justify-content: space-around; align-items: center;
            margin-top: 12px; padding: 10px 8px 4px;
            border-top: 1px solid var(--divider-color, #444);
          }
          .info-cell {
            display: flex; flex-direction: column; align-items: center; gap: 3px;
            flex: 1;
          }
          .info-cell + .info-cell {
            border-left: 1px solid var(--divider-color, #444);
          }
          .info-value {
            font-size: 0.95em; font-weight: 500;
            color: var(--primary-text-color);
          }
          :host [hidden] { display: none; }
        </style>
        <ha-card>
          <div class="card-header" id="title"></div>
          <div id="chart-container"></div>
          <div class="legend" id="legend"></div>
          <div class="info-bar" id="info-bar"></div>
        </ha-card>`;
    }
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  getCardSize() { return 4; }

  static getConfigElement() {
    return document.createElement('solar-mask-card-editor');
  }

  static getStubConfig(hass) {
    const device = Object.values(hass?.devices || {}).find(isSolarMaskDevice);
    return device ? { device: device.id } : {};
  }

  _requestRegistry() {
    const hass = this._hass;
    if (this._registryRequested &&
        this._registrySnapshot === hass.entities &&
        this._registryConnection === hass.connection &&
        this._registryConnected === hass.connected) return;

    this._registryRequested = true;
    this._registrySnapshot = hass.entities;
    this._registryConnection = hass.connection;
    this._registryConnected = hass.connected;
    this._registryStatus = 'loading';
    const request = (this._registryRequest || 0) + 1;
    this._registryRequest = request;
    Promise.resolve()
      .then(() => hass.callWS({ type: 'config/entity_registry/list' }))
      .then(entries => {
        if (!Array.isArray(entries)) throw new Error('Invalid entity registry response');
        if (request !== this._registryRequest) return;
        this._registryEntries = entries;
        this._registryStatus = 'ready';
        this._render();
      })
      .catch(error => {
        if (request !== this._registryRequest) return;
        this._registryStatus = 'error';
        this._registryError = error instanceof Error ? error.message : String(error);
        this._render();
      });
  }

  _showMessage(message) {
    const paragraph = document.createElement('p');
    paragraph.style.color = 'var(--error-color)';
    paragraph.textContent = message;
    this.shadowRoot.getElementById('chart-container').replaceChildren(paragraph);
    this.shadowRoot.getElementById('legend').replaceChildren();
    this.shadowRoot.getElementById('info-bar').replaceChildren();
  }

  _render() {
    if (!this._config || !this._hass) return;
    const cfg      = this._config;

    const title = this.shadowRoot.getElementById('title');
    const legendElement = this.shadowRoot.getElementById('legend');
    const infoBar = this.shadowRoot.getElementById('info-bar');
    title.hidden = cfg.show_title === false;
    legendElement.hidden = cfg.show_legend === false;
    infoBar.hidden = cfg.show_sensors === false;
    title.textContent = cfg.title || 'Diagramme solaire';

    let diagramEntity = cfg.entity;
    let sunEntity = cfg.sun_entity;
    let startEntity = cfg.entity?.replace('solar_diagram', 'sun_start');
    let endEntity = cfg.entity?.replace('solar_diagram', 'sun_end');
    if (cfg.device) {
      this._requestRegistry();
      if (this._registryStatus === 'loading') {
        this._showMessage('Loading Solar Mask zone…');
        return;
      }
      if (this._registryStatus === 'error') {
        this._showMessage(`Unable to load entity registry: ${this._registryError}`);
        return;
      }
      const entries = this._registryEntries.filter(
        entry => entry.device_id === cfg.device && entry.platform === 'solar_mask' && !entry.disabled_by
      );
      const findEntity = suffix => entries.find(
        entry => entry.entity_id?.startsWith('sensor.') &&
          entry.unique_id?.endsWith(`_${suffix}`)
      )?.entity_id;
      diagramEntity = findEntity('solar_diagram');
      sunEntity = findEntity('sun_effective_elevation');
      startEntity = findEntity('sun_start');
      endEntity = findEntity('sun_end');
      if (!diagramEntity) {
        this._showMessage('No solar diagram sensor found for this zone.');
        return;
      }
    } else if (!diagramEntity) {
      this._showMessage('Select a Solar Mask zone in the card editor.');
      return;
    }

    const stateObj = this._hass.states[diagramEntity];
    const sunObj = sunEntity ? this._hass.states[sunEntity] : null;
    title.textContent = cfg.title || stateObj?.attributes?.friendly_name || 'Diagramme solaire';

    if (!stateObj) {
      this._showMessage(`Entité introuvable : ${diagramEntity}`);
      return;
    }

    const attr   = stateObj.attributes;
    const height = cfg.height || 320;
    const W = 600, H = height;
    const ml = 38, mr = 12, mt = 10, mb = 36;
    const cW = W - ml - mr, cH = H - mt - mb;

    const toX = az => ml + az / 360 * cW;
    const toY = el => mt + cH - Math.max(el, 0) / 75 * cH;

    // Équinoxe : moyenne mars + septembre (trajectoires très proches, on prend mars)
    const SERIES = [
      { key: 'path_solstice_ete',   label: 'Solstice d\'été',  color: '#FDD835', width: 2,   dash: '7,4' },
      { key: 'path_equinoxe_mars',  label: 'Équinoxe',         color: '#FFB74D', width: 2,   dash: '7,4' },
      { key: 'path_solstice_hiver', label: 'Solstice d\'hiver', color: '#64B5F6', width: 2,   dash: '7,4' },
      { key: 'path_aujourdhui',     label: "Aujourd'hui",       color: '#43A047', width: 3.5, dash: '' },
    ];

    let s = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;

    // Background
    s += `<rect x="${ml}" y="${mt}" width="${cW}" height="${cH}"
            fill="var(--card-background-color,#1c1c1e)" rx="4"/>`;

    // Grid
    s += `<g stroke="var(--divider-color,#444)" stroke-width="0.5" opacity="0.6">`;
    for (let el = 0; el <= 75; el += 15) {
      const y = toY(el);
      s += `<line x1="${ml}" y1="${y}" x2="${ml+cW}" y2="${y}"/>`;
      s += `<text x="${ml-4}" y="${y+4}" text-anchor="end" font-size="9"
              fill="var(--secondary-text-color,#888)">${el}°</text>`;
    }
    for (const [az, label] of [[0,'N'],[45,'NE'],[90,'E'],[135,'SE'],[180,'S'],[225,'SO'],[270,'O'],[315,'NO'],[360,'N']]) {
      const x = toX(az);
      s += `<line x1="${x}" y1="${mt}" x2="${x}" y2="${mt+cH}"/>`;
      s += `<text x="${x}" y="${mt+cH+14}" text-anchor="middle" font-size="9"
              fill="var(--secondary-text-color,#888)">${label}</text>`;
    }
    s += `</g>`;

    // Axis labels
    s += `<text x="${ml+cW/2}" y="${H-2}" text-anchor="middle" font-size="10"
            fill="var(--secondary-text-color,#888)">Azimut</text>`;
    s += `<text x="10" y="${mt+cH/2}" text-anchor="middle" font-size="10"
            fill="var(--secondary-text-color,#888)"
            transform="rotate(-90,10,${mt+cH/2})">Élévation (°)</text>`;

    // Horizon line
    s += `<line x1="${ml}" y1="${toY(0)}" x2="${ml+cW}" y2="${toY(0)}"
            stroke="var(--secondary-text-color,#888)" stroke-width="1" opacity="0.5"/>`;

    // Mask — orange, fond 66% opacité
    const maskPts = attr.mask || [];
    if (maskPts.length >= 2) {
      const poly = maskPts.map(p => `${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`).join(' ');
      const bR   = `${toX(maskPts[maskPts.length-1].x).toFixed(1)},${toY(0).toFixed(1)}`;
      const bL   = `${toX(maskPts[0].x).toFixed(1)},${toY(0).toFixed(1)}`;
      s += `<polygon points="${poly} ${bR} ${bL}" fill="#FF6F00" opacity="0.25"/>`;
      s += `<polyline points="${poly}" fill="none" stroke="#FF6F00"
              stroke-width="2" stroke-linejoin="round"/>`;
    }

    // Sun paths — aujourd'hui dessiné en dernier (au-dessus)
    const order = [
      ...SERIES.filter(s => s.key !== 'path_aujourdhui'),
      SERIES.find(s => s.key === 'path_aujourdhui'),
    ];

    for (const serie of order) {
      const pts = (attr[serie.key] || []).filter(p => p.y >= -1);
      if (pts.length < 2) continue;
      const d    = this._smoothPath(pts, toX, toY);
      const dash = serie.dash ? `stroke-dasharray="${serie.dash}"` : '';
      s += `<path d="${d}" fill="none" stroke="${serie.color}"
              stroke-width="${serie.width}" stroke-linecap="round"
              stroke-linejoin="round" opacity="0.95" ${dash}/>`;
    }

    // Current sun dot
    if (sunObj) {
      const az      = parseFloat(sunObj.attributes.sun_azimuth)  || 0;
      const elev    = parseFloat(sunObj.attributes.sun_elevation) || 0;
      const effElev = parseFloat(sunObj.state) || 0;
      if (elev > 0) {
        const cx = toX(az), cy = toY(elev);
        const dotColor = effElev > 0 ? '#FF6F00' : '#9E9E9E';
        s += `<circle cx="${cx}" cy="${cy}" r="9" fill="${dotColor}" opacity="0.22"/>`;
        s += `<circle cx="${cx}" cy="${cy}" r="5.5" fill="${dotColor}"
                stroke="white" stroke-width="2"/>`;
      }
    }

    s += `</svg>`;
    this.shadowRoot.getElementById('chart-container').innerHTML = s;

    // Legend
    let legend = `
      <div class="legend-item">
        <svg width="26" height="12">
          <rect x="0" y="1" width="26" height="10" fill="#FF6F00" opacity="0.25" rx="2"/>
          <line x1="0" y1="6" x2="26" y2="6" stroke="#FF6F00" stroke-width="2"/>
        </svg>
        <span>Horizon (masque)</span>
      </div>`;

    for (const serie of SERIES) {
      const dash = serie.dash ? `stroke-dasharray="${serie.dash}"` : '';
      legend += `
        <div class="legend-item">
          <svg width="26" height="10">
            <line x1="0" y1="5" x2="26" y2="5"
              stroke="${serie.color}" stroke-width="${Math.min(serie.width + 0.5, 3.5)}" ${dash}/>
          </svg>
          <span>${serie.label}</span>
        </div>`;
    }

    if (sunObj) {
      const effElev  = parseFloat(sunObj.state) || 0;
      const dotColor = effElev > 0 ? '#FF6F00' : '#9E9E9E';
      legend += `
        <div class="legend-item">
          <svg width="14" height="14">
            <circle cx="7" cy="7" r="5" fill="${dotColor}" stroke="white" stroke-width="1.5"/>
          </svg>
          <span>${effElev > 0 ? 'Soleil (visible)' : 'Soleil (masqué)'}</span>
        </div>`;
    }

    legendElement.innerHTML = legend;

    // ── Info bar ───────────────────────────────────────────────────────────
    const fmtTime = (entityId) => {
      const obj = this._hass.states[entityId];
      if (!obj || ['unknown','unavailable'].includes(obj.state)) return '--:--';
      try {
        const d = new Date(obj.state);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch { return '--:--'; }
    };

    const sunElevVal = sunObj ? parseFloat(sunObj.attributes.sun_elevation) : null;
    const effElevVal = sunObj ? parseFloat(sunObj.state) : null;
    const elevStr    = sunElevVal !== null && !isNaN(sunElevVal)
      ? `${sunElevVal.toFixed(1)}°`
      : '--';
    const elevColor  = (effElevVal !== null && effElevVal > 0)
      ? '#FF6F00' : 'var(--secondary-text-color, #888)';

    infoBar.innerHTML = `
      <div class="info-cell">
        
        <div class="info-label">Lever du soleil</div>
        <div class="info-value">${fmtTime(startEntity)}</div>
      </div>
      <div class="info-cell">
        
        <div class="info-label">Élévation actuelle</div>
        <div class="info-value" style="color:${elevColor}">${elevStr}</div>
      </div>
      <div class="info-cell">
        
        <div class="info-label">Coucher du soleil</div>
        <div class="info-value">${fmtTime(endEntity)}</div>
      </div>`;
  }

  _smoothPath(pts, toX, toY) {
    const m = pts.map(p => [toX(p.x), toY(p.y)]);
    if (m.length < 2) return '';
    let d = `M ${m[0][0].toFixed(1)} ${m[0][1].toFixed(1)}`;
    for (let i = 1; i < m.length; i++) {
      const p0 = m[Math.max(i-2,0)], p1 = m[i-1];
      const p2 = m[i],               p3 = m[Math.min(i+1,m.length-1)];
      const t  = 0.3;
      const cp1x = p1[0]+(p2[0]-p0[0])*t, cp1y = p1[1]+(p2[1]-p0[1])*t;
      const cp2x = p2[0]-(p3[0]-p1[0])*t, cp2y = p2[1]-(p3[1]-p1[1])*t;
      d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)},${cp2x.toFixed(1)} ${cp2y.toFixed(1)},${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    return d;
  }
}

function isSolarMaskDevice(device) {
  return device.identifiers?.some(identifier => identifier[0] === 'solar_mask');
}

class SolarMaskCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; color: var(--primary-text-color); }
        .fields { display: grid; gap: 16px; }
        .field { display: grid; gap: 6px; }
        .field[hidden] { display: none; }
        select, input[type="text"], input[type="number"] {
          box-sizing: border-box; width: 100%; padding: 10px 12px;
          color: var(--primary-text-color);
          background: var(--card-background-color, transparent);
          border: 1px solid var(--divider-color, #888); border-radius: 4px;
          font: inherit;
        }
        .toggle { display: flex; align-items: center; gap: 10px; }
        input[type="checkbox"] { accent-color: var(--primary-color); }
      </style>
      <div class="fields">
        <div class="field">
          <label for="device" id="device-label"></label>
          <select id="device"></select>
        </div>
        <div class="field" id="legacy-entity">
          <label for="entity" id="entity-label"></label>
          <select id="entity"></select>
        </div>
        <div class="field" id="legacy-sun_entity">
          <label for="sun_entity" id="sun_entity-label"></label>
          <select id="sun_entity"></select>
        </div>
        <div class="field">
          <label for="title" id="title-label"></label>
          <input id="title" type="text">
        </div>
        <div class="field">
          <label for="height" id="height-label"></label>
          <input id="height" type="number" min="1" step="1" placeholder="320">
        </div>
        <label class="toggle">
          <input id="show_title" type="checkbox">
          <span id="show_title-label"></span>
        </label>
        <label class="toggle">
          <input id="show_legend" type="checkbox">
          <span id="show_legend-label"></span>
        </label>
        <label class="toggle">
          <input id="show_sensors" type="checkbox">
          <span id="show_sensors-label"></span>
        </label>
      </div>`;
    for (const name of ['device', 'entity', 'sun_entity', 'title', 'height', 'show_title', 'show_legend', 'show_sensors']) {
      const input = this.shadowRoot.getElementById(name);
      input.addEventListener(input.tagName === 'SELECT' || input.type === 'checkbox' ? 'change' : 'input',
        () => this._valueChanged(name, input));
    }
  }

  setConfig(config) {
    this._config = { ...config };
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this._render();
  }

  _render() {
    if (!this._config) return;
    const french = this._hass?.language?.toLowerCase().startsWith('fr');
    const labels = french ? {
      device: 'Zone Solar Mask',
      entity: 'Capteur du diagramme solaire (ancien format)',
      sun_entity: "Capteur d'élévation solaire (ancien format, facultatif)",
      title: 'Titre', height: 'Hauteur du graphique (px)',
      show_title: 'Afficher le titre', show_legend: 'Afficher la légende',
      show_sensors: 'Afficher les capteurs',
      none: 'Aucun',
    } : {
      device: 'Solar Mask zone',
      entity: 'Solar diagram sensor (legacy)',
      sun_entity: 'Sun elevation sensor (legacy, optional)',
      title: 'Title', height: 'Chart height (px)',
      show_title: 'Show title', show_legend: 'Show legend',
      show_sensors: 'Show sensors',
      none: 'None',
    };
    for (const name of ['device', 'entity', 'sun_entity', 'title', 'height', 'show_title', 'show_legend', 'show_sensors']) {
      this.shadowRoot.getElementById(`${name}-label`).textContent = labels[name];
    }
    this._updateDeviceOptions(labels.none);
    for (const name of ['entity', 'sun_entity']) {
      this.shadowRoot.getElementById(`legacy-${name}`).hidden =
        !!this._config.device || !this._config.entity;
    }
    for (const name of ['entity', 'sun_entity']) {
      this._updateEntityOptions(name, labels.none);
    }
    for (const name of ['title', 'height']) {
      const input = this.shadowRoot.getElementById(name);
      const value = this._config[name] == null ? '' : String(this._config[name]);
      if (input.value !== value) input.value = value;
    }
    for (const name of ['show_title', 'show_legend', 'show_sensors']) {
      this.shadowRoot.getElementById(name).checked = this._config[name] !== false;
    }
  }

  _updateDeviceOptions(noneLabel) {
    const select = this.shadowRoot.getElementById('device');
    const selected = this._config.device || '';
    const devices = Object.values(this._hass?.devices || {}).filter(isSolarMaskDevice);
    const options = devices.map(device => [device.id, device.name_by_user || device.name || device.id]);
    options.sort((a, b) => a[1].localeCompare(b[1]));
    if (selected && !options.some(([id]) => id === selected)) options.push([selected, selected]);
    const key = JSON.stringify([selected, noneLabel, options]);
    if (select._optionsKey === key) return;
    select._optionsKey = key;
    select.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = noneLabel;
    select.appendChild(none);
    for (const [id, label] of options) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = label;
      select.appendChild(option);
    }
    select.value = selected;
  }

  _updateEntityOptions(name, noneLabel) {
    const select = this.shadowRoot.getElementById(name);
    const selected = this._config[name] || '';
    const states = this._hass?.states || {};
    const entities = Object.keys(states).filter(id => id.startsWith('sensor.')).sort();
    if (selected && !entities.includes(selected)) entities.push(selected);
    const options = entities.map(id => [id, states[id]?.attributes?.friendly_name || id]);
    const key = JSON.stringify([selected, noneLabel, options]);
    if (select._optionsKey === key) return;
    select._optionsKey = key;
    select.replaceChildren();
    const none = document.createElement('option');
    none.value = '';
    none.textContent = noneLabel;
    none.disabled = name === 'entity';
    select.appendChild(none);
    for (const [id, friendlyName] of options) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = friendlyName === id ? id : `${friendlyName} (${id})`;
      select.appendChild(option);
    }
    select.value = selected;
  }

  _valueChanged(name, input) {
    const config = { ...this._config };
    if (name === 'height' && !input.validity.valid) {
      input.reportValidity();
      return;
    }
    if (name === 'device' && input.value) {
      config.device = input.value;
      delete config.entity;
      delete config.sun_entity;
    } else if (input.type === 'checkbox') {
      config[name] = input.checked;
    } else if (name === 'height' && input.value) {
      const height = Number(input.value);
      if (!Number.isFinite(height) || height <= 0) return;
      config[name] = height;
    } else if (input.value) {
      config[name] = input.value;
    } else {
      delete config[name];
    }
    this._config = config;
    this._render();
    this.dispatchEvent(new CustomEvent('config-changed', {
      detail: { config }, bubbles: true, composed: true,
    }));
  }
}

customElements.define('solar-mask-card', SolarMaskCard);
customElements.define('solar-mask-card-editor', SolarMaskCardEditor);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'solar-mask-card',
  name: 'Solar Mask Card',
  description: 'Sun paths over a horizon mask — solar_mask integration.',
  preview: true,
});
