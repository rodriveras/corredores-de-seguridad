const Utils = {
    initPanes() {
        if (!window.map) return false;
        if (!map.getPane('premiumPane')) {
            map.createPane('premiumPane');
            map.getPane('premiumPane').style.zIndex = 650;
        }
        return true;
    },

    isPointInPolygon(pt, poly) {
        if (!pt || !poly || !Array.isArray(poly)) return false;
        // Handle both simple rings and nested ring arrays
        const ring = (Array.isArray(poly[0]) && Array.isArray(poly[0][0])) ? poly[0] : poly;
        const x = pt[0], y = pt[1];
        let inside = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const xi = ring[i][0], yi = ring[i][1];
            const xj = ring[j][0], yj = ring[j][1];
            const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
            if (intersect) inside = !inside;
        }
        return inside;
    },

    isInsideCameraCoverage(pt) {
        const cams = window.json_CoberturadeCamarasdeVigilancia_4;
        if (!cams || !cams.features) return false;
        for (const f of cams.features) {
            if (!f.geometry) continue;
            const type = f.geometry.type;
            const coords = f.geometry.coordinates;
            if (type === 'Polygon') {
                if (this.isPointInPolygon(pt, coords[0])) return true;
            } else if (type === 'MultiPolygon') {
                for (const poly of coords) {
                    if (this.isPointInPolygon(pt, poly[0])) return true;
                }
            }
        }
        return false;
    }
};

const RiskMatrix = {
    heatLayer: null,
    crimeWeights: {
        "violencia": 1.0,  // Max intensity
        "robo": 0.8,
        "hurto": 0.5,
        "default": 0.4
    },
    toggle(active) {
        if (!Utils.initPanes()) return;
        if (active) {
            console.log("RiskMatrix: Activating Heatmap...");
            if (typeof L.heatLayer !== 'function') {
                console.error("RiskMatrix: Leaflet Heat library NOT found!");
                return;
            }

            let points = [];
            const crimes = window.json_Delitos_2024_5;

            if (crimes && crimes.features) {
                console.log(`RiskMatrix: Processing ${crimes.features.length} points from json_Delitos_2024_5`);
                crimes.features.forEach(f => {
                    if (f.geometry && f.geometry.coordinates) {
                        const coords = f.geometry.coordinates;
                        const meta = (f.properties && f.properties.layer ? f.properties.layer : "").toLowerCase();

                        let weight = this.crimeWeights.default;
                        // Prioritize violence, then robbery, then theft
                        if (meta.includes('violencia') || meta.includes('intimidacion')) weight = this.crimeWeights.violencia;
                        else if (meta.includes('robo')) weight = this.crimeWeights.robo;
                        else if (meta.includes('hurto')) weight = this.crimeWeights.hurto;

                        // Leaflet Heat expects [lat, lng, intensity]
                        points.push([coords[1], coords[0], weight]);
                    }
                });
            } else {
                console.warn("RiskMatrix: No features found in json_Delitos_2024_5");
            }

            if (this.heatLayer) map.removeLayer(this.heatLayer);

            // Standardizing heatmap parameters for urban scale
            this.heatLayer = L.heatLayer(points, {
                radius: 35,
                blur: 20,
                max: 1.0,
                minOpacity: 0.4
            }).addTo(map);

            const legend = document.getElementById('risk-legend');
            if (legend) legend.style.display = 'grid';
        } else {
            console.log("RiskMatrix: Deactivating Heatmap...");
            if (this.heatLayer) map.removeLayer(this.heatLayer);
            const legend = document.getElementById('risk-legend');
            if (legend) legend.style.display = 'none';
        }
    }
};

const SafeCorridors = {
    layerGroup: L.layerGroup(),
    analyzed: false,
    grid: {},
    gridSize: 0.002,

    resetGrid() { this.grid = {}; },

    addToGrid(lat, lng, type, metadata) {
        if (isNaN(lat) || isNaN(lng)) return;
        const gx = Math.floor(lng / this.gridSize);
        const gy = Math.floor(lat / this.gridSize);
        const key = `${gx},${gy}`;
        if (!this.grid[key]) this.grid[key] = [];
        this.grid[key].push({ lat, lng, type, metadata });
    },

    queryGrid(lat, lng, radiusDeg) {
        const gx = Math.floor(lng / this.gridSize);
        const gy = Math.floor(lat / this.gridSize);
        let results = [];
        const r2 = radiusDeg * radiusDeg;
        for (let x = gx - 1; x <= gx + 1; x++) {
            for (let y = gy - 1; y <= gy + 1; y++) {
                const key = `${x},${y}`;
                if (this.grid[key]) {
                    this.grid[key].forEach(pt => {
                        const d2 = Math.pow(lat - pt.lat, 2) + Math.pow(lng - pt.lng, 2);
                        if (d2 < r2) results.push(pt);
                    });
                }
            }
        }
        return results;
    },

    async analyze() {
        if (!Utils.initPanes()) return;
        if (this.analyzed) {
            this.layerGroup.addTo(map);
            return;
        }

        const toggleParent = document.getElementById('safe-corridors-toggle')?.parentElement?.parentElement;
        let progressBox = document.getElementById('analysis-progress');
        if (!progressBox && toggleParent) {
            progressBox = document.createElement('div');
            progressBox.id = 'analysis-progress';
            progressBox.style.cssText = 'font-size:0.7rem; color:var(--primary); margin-top:5px; font-weight:bold;';
            toggleParent.appendChild(progressBox);
        }

        try {
            this.resetGrid();
            const extractCoords = (f) => {
                if (!f || !f.geometry || !f.geometry.coordinates) return [];
                const type = f.geometry.type;
                const c = f.geometry.coordinates;
                if (type === 'Point') return [c];
                if (type === 'MultiPoint') return c;
                if (type === 'Polygon' && c[0]) return [c[0][0]];
                if (type === 'MultiPolygon' && c[0] && c[0][0]) return [c[0][0][0]];
                return [];
            };

            const dataSets = [
                { data: window.json_Escuelas_10, type: 'school', name: 'Escuelas' },
                { data: window.json_JardinesInfantiles_11, type: 'school', name: 'Jardines' },
                { data: window.json_Luminarias_9, type: 'light', name: 'Luminarias' },
                { data: window.json_Delitos_2024_5, type: 'crime', name: 'Delitos' }
            ];

            for (const ds of dataSets) {
                if (ds.data && ds.data.features) {
                    if (progressBox) progressBox.innerHTML = `Indexando ${ds.name}...`;
                    await new Promise(r => setTimeout(r, 10));
                    ds.data.features.forEach(f => {
                        extractCoords(f).forEach(pt => {
                            if (pt && pt.length >= 2) this.addToGrid(pt[1], pt[0], ds.type, "");
                        });
                    });
                }
            }

            const cesfam = window.json_UsuariosCesfams_12;
            if (cesfam && cesfam.features) {
                if (progressBox) progressBox.innerHTML = `Analizando usuarios...`;
                for (let i = 0; i < cesfam.features.length; i += 15) {
                    const pts = extractCoords(cesfam.features[i]);
                    if (pts[0]) this.addToGrid(pts[0][1], pts[0][0], 'user', "");
                }
            }

            const streets = window.json_Calles_6;
            if (!streets) throw new Error("Datos de calles no listos");

            this.layerGroup.clearLayers();
            const total = streets.features.length;

            for (let i = 0; i < total; i += 2) {
                const s = streets.features[i];
                if (!s || !s.geometry) continue;
                let coords = s.geometry.coordinates;
                if (s.geometry.type === 'MultiLineString') coords = coords[0];
                if (!coords || coords.length < 2) continue;

                const mid = coords[Math.floor(coords.length / 2)];

                // Urban Limit check
                let insideLimit = false;
                const limits = [window.json_Limite_urb_3, window.json_Limite_urb_0];
                for (const l of limits) {
                    if (l?.features?.[0]) {
                        const poly = l.features[0].geometry.coordinates[0];
                        if (Utils.isPointInPolygon(mid, poly)) { insideLimit = true; break; }
                    }
                }
                if (!insideLimit) continue;

                const hasCamera = Utils.isInsideCameraCoverage(mid);
                const nearby = this.queryGrid(mid[1], mid[0], 0.0015);

                let lights = 0, crimes = 0, schools = false, users = 0;
                nearby.forEach(p => {
                    if (p.type === 'light') lights++;
                    else if (p.type === 'school') schools = true;
                    else if (p.type === 'user') users++;
                    else if (p.type === 'crime') crimes++;
                });

                let score = (lights * 1) + (schools ? 35 : 0) + (users > 5 ? 15 : 0);
                if (hasCamera) score = 100;
                else score -= (crimes * 15);

                const color = score >= 50 ? '#10b981' : (score > 10 ? '#f59e0b' : '#ef4444');

                L.polyline(coords.map(c => [c[1], c[0]]), {
                    color: color, weight: hasCamera ? 6 : 3, opacity: 0.8, pane: 'premiumPane'
                }).bindPopup(`<strong>Vigilancia:</strong> ${hasCamera ? 'SI' : 'NO'}<br><strong>Crimen:</strong> ${crimes}`).addTo(this.layerGroup);

                if (i % 1000 === 0 && progressBox) {
                    progressBox.innerHTML = `Procesando: ${Math.round((i / total) * 100)}%`;
                    await new Promise(r => setTimeout(r, 1));
                }
            }

            this.analyzed = true;
            this.layerGroup.addTo(map);
            if (progressBox) progressBox.innerHTML = 'Listo';
        } catch (e) {
            console.error(e);
            if (progressBox) progressBox.innerHTML = 'Error en motor';
        }
    },

    toggle(active) {
        if (!Utils.initPanes()) return;
        if (active) this.analyze();
        else if (window.map) map.removeLayer(this.layerGroup);
    }
};

const ShadowAnalytics = {
    layer: L.layerGroup(),
    toggle(active) {
        if (!Utils.initPanes()) return;
        if (active) {
            const crimes = window.json_Delitos_2024_5;
            if (!crimes) return;
            let shadowCount = 0;
            crimes.features.forEach(f => {
                const c = f.geometry.coordinates;
                if (!Utils.isInsideCameraCoverage(c)) {
                    L.circleMarker([c[1], c[0]], {
                        radius: 8,
                        color: '#ef4444',
                        weight: 2,
                        fillColor: '#ef4444',
                        fillOpacity: 0.6
                    })
                        .bindPopup(`
                        <div style="font-family:sans-serif; padding:5px;">
                            <strong style="color:#ef4444; font-size:1rem;"><i class="fas fa-ghost"></i> Sombra Detectada</strong>
                            <hr style="margin:5px 0; border:0; border-top:1px solid #eee;">
                            <div style="font-size:0.85rem; line-height:1.4;">
                                <strong>Estado:</strong> Delito sin vigilancia<br>
                                <span style="color:#666;">Sugerencia: Nueva instalación necesaria.</span>
                            </div>
                        </div>
                    `)
                        .addTo(this.layer);
                    shadowCount++;
                }
            });
            this.layer.addTo(map);
            const el = document.getElementById('stat-shadows');
            if (el) el.innerText = shadowCount;
        } else {
            this.layer.clearLayers();
            if (window.map) map.removeLayer(this.layer);
        }
    }
};

const ImpactSimulator = {
    layer: L.layerGroup(),
    start() {
        const btn = document.getElementById('start-sim-btn');
        if (btn) btn.innerText = 'Clic en el mapa...';
        map.once('click', e => {
            if (btn) btn.innerText = 'Añadir Cámara Virtual';
            L.circle(e.latlng, { radius: 150, color: '#10b981' }).addTo(this.layer);
            this.layer.addTo(map);
            let saved = 0;
            if (window.json_Delitos_2024_5) {
                window.json_Delitos_2024_5.features.forEach(f => {
                    const d = map.distance(e.latlng, [f.geometry.coordinates[1], f.geometry.coordinates[0]]);
                    if (d < 150) saved++;
                });
            }
            const el = document.getElementById('impact-stat');
            if (el) el.innerText = `${saved} delitos cubiertos`;
        });
    },
    reset() {
        this.layer.clearLayers();
        const el = document.getElementById('impact-stat');
        if (el) el.innerText = '0 delitos cubiertos';
    }
};

// --- APP INITIALIZATION ---
function initApp() {
    console.log(">>> MOTOR ANALITICO V4.0 ACTIVO <<<");

    // Safety check for map
    if (!window.map) {
        console.warn("Map not ready, retrying in 500ms...");
        setTimeout(initApp, 500);
        return;
    }

    const actions = {
        'risk-matrix-toggle': (e) => RiskMatrix.toggle(e.target.checked),
        'shadow-detection-toggle': (e) => ShadowAnalytics.toggle(e.target.checked),
        'safe-corridors-toggle': (e) => SafeCorridors.toggle(e.target.checked),
        'start-sim-btn': () => ImpactSimulator.start(),
        'reset-sim-btn': () => ImpactSimulator.reset()
    };

    for (const [id, fn] of Object.entries(actions)) {
        const el = document.getElementById(id);
        if (el) {
            console.log(`Binding listener for ${id}`);
            const event = id.includes('toggle') ? 'change' : 'click';
            // Remove existing to avoid duplicates
            el.removeEventListener(event, fn);
            el.addEventListener(event, fn);
        }
    }

    // Initial stats
    const cams = window.json_CoberturadeCamarasdeVigilancia_4;
    if (cams && cams.features) {
        const el = document.getElementById('stat-cameras');
        if (el) el.innerText = cams.features.length;
    }
}

// Force initialization
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}
