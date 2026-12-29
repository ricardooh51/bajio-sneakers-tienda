/**
 * Bajío Sneakers — Motor Backend v1.0 (Cierre Técnico)
 * Fuente de verdad: Google Sheets (Configuracion, Inventario, Pedidos)
 * Reglas permanentes: ver AGENTS.md
 */

const SPREADSHEET_ID = '1ZagosxRuR0CVoXMMARdidruCMNXZ7VxZx54yXODzZts';
const MAPA_LINK_DEFAULT = 'https://www.google.com/maps/search/?api=1&query=19.4019125,-98.9769531';
const MAPA_EMBED_DEFAULT =
  'https://www.google.com/maps/embed?pb=!1m14!1m8!1m3!1d15052.97120898847!2d-98.9769531!3d19.4019125!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x85d1e3705c3ad799%3A0x1a6e91021185a183!2zQzIyRitRNjcsIENoaW1hbGh1YWPDoW4sIE3DqXgu!5e0!3m2!1ses-419!2smx!4v1798241237480!5m2!1ses-419!2smx';

const MINUTOS_APARTADO_DEFAULT = 60;
const GRACIA_MINUTOS = 10;
const MINIMO_MAYOREO_DEFAULT = 6;
const DESCUENTO_MAYOREO_DEFAULT = 0.05;
const UMBRAL_NEGOCIACION_PARES = 20;
const LOCK_TIMEOUT_MS = 10000;
const MSG_LOCK_OCUPADO = 'Sistema ocupado, reintenta en unos segundos.';
const CP_RECOLECCION_INTERNO = '56340';

const ENTREGA_MAP = {
  RETIRO: 'RECOLECCION',
  RECOLECCION: 'RECOLECCION',
  METRO: 'PUNTO_METRO',
  PUNTO_METRO: 'PUNTO_METRO',
  ENVIO: 'ENVIO_PAQUETERIA',
  ENVIO_PAQUETERIA: 'ENVIO_PAQUETERIA'
};

// Columnas extendidas en Pedidos (1-based) sin alterar columnas existentes A-N (1-14)
const COL_PED_FOLIO = 1;            // A
const COL_PED_CREADO = 2;           // B
const COL_PED_EXPIRA = 3;           // C
const COL_PED_ESTADO = 4;           // D
const COL_PED_NOMBRE = 5;           // E
const COL_PED_TEL = 6;              // F
const COL_PED_PARES = 7;            // G
const COL_PED_SUBTOTAL = 8;         // H
const COL_PED_DESCUENTO = 9;        // I
const COL_PED_TOTAL = 10;           // J
const COL_PED_DETALLE = 11;         // K
const COL_PED_WA = 12;              // L
const COL_PED_IDEM = 13;            // M
const COL_PED_VENCIDO_EN = 14;      // N
const COL_PED_TIPO_ENTREGA = 15;    // O
const COL_PED_CP = 16;              // P
const COL_PED_METRO = 17;           // Q
const COL_PED_CORTE_LIB = 18;       // R

function getSpreadsheet_() {
  return SpreadsheetApp.getActive() || SpreadsheetApp.openById(SPREADSHEET_ID);
}

function doGet(e) {
  try {
    const accion = (e && e.parameter && e.parameter.accion) ? String(e.parameter.accion).trim() : 'catalogo';
    if (accion === 'envios') {
      return jsonResponse_({ ok: true, opciones: obtenerEnviosPuntos_() });
    }
    if (accion === 'negocio_qr') {
      const origen = (e && e.parameter && e.parameter.origen) ? String(e.parameter.origen).trim() : 'qr_mostrador';
      return jsonResponse_(obtenerDatosNegocioYQr(origen));
    }
    return jsonResponse_(obtenerCatalogo());
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    const body = JSON.parse(raw);
    const accion = String(body.accion || 'apartar').trim().toLowerCase();

    if (accion === 'confirmar_pedido' || accion === 'confirmar') {
      return jsonResponse_(confirmarPedido(body.folio));
    }
    if (accion === 'cancelar_pedido' || accion === 'cancelar') {
      return jsonResponse_(cancelarPedido(body.folio));
    }
    if (accion === 'cambiar_estado') {
      return jsonResponse_(cambiarEstadoPedido(body.folio, body.nuevo_estado));
    }
    if (accion === 'liberar_vencidos') {
      return jsonResponse_(liberarReservasVencidas());
    }
    if (accion === 'reconciliar_stock') {
      return jsonResponse_(reconciliarStockReservado());
    }
    return jsonResponse_(crearApartado(body));
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Sanitización contra inyección de fórmulas en Google Sheets.
 * Si el texto inicia con =, +, -, @, \t o \r, antepone apóstrofe (').
 */
function sanitizarCelda_(valor) {
  if (valor === null || valor === undefined) return '';
  const s = String(valor);
  if (!s) return '';
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s.trim();
}

function sanitizarParaTextoPlano_(valor) {
  if (valor === null || valor === undefined) return '';
  return String(valor).trim();
}

function limpiarTelefono_(raw) {
  let s = String(raw || '').trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('+52')) {
    s = s.slice(3);
  } else if (s.length === 12 && s.startsWith('52')) {
    s = s.slice(2);
  }
  return s;
}

function normalizarTipoEntrega_(raw) {
  const clave = String(raw || '').trim().toUpperCase();
  if (!clave) return 'RECOLECCION';
  return ENTREGA_MAP[clave] || '';
}

function validarClienteYEntrega_(payload) {
  const nombreCrudo = String((payload && payload.cliente_nombre) || '');
  const nombreSinFormula = nombreCrudo.trim();
  const palabras = nombreSinFormula.split(/\s+/).filter(Boolean);
  if (!nombreSinFormula || palabras.length < 2) {
    throw new Error('Nombre completo obligatorio (mínimo 2 palabras).');
  }

  const telLimpio = limpiarTelefono_(payload && payload.cliente_tel);
  if (!/^\d{10}$/.test(telLimpio)) {
    throw new Error('Teléfono WhatsApp inválido: debe contener exactamente 10 dígitos numéricos.');
  }

  const tipoEntregaRaw = (payload && (payload.tipo_entrega || payload.entrega_tipo)) || 'RECOLECCION';
  const tipoEntrega = normalizarTipoEntrega_(tipoEntregaRaw);
  if (!tipoEntrega) {
    throw new Error(`Modalidad de entrega no válida: ${String(tipoEntregaRaw)}.`);
  }

  let codigoPostal = '';
  let estacionMetro = '';

  if (tipoEntrega === 'ENVIO_PAQUETERIA') {
    const cpRaw = String((payload && (payload.codigo_postal || payload.cp)) || '').trim();
    if (!/^\d{5}$/.test(cpRaw)) {
      throw new Error('Código Postal obligatorio de exactamente 5 dígitos para envío por paquetería.');
    }
    codigoPostal = cpRaw;
  } else if (tipoEntrega === 'RECOLECCION') {
    codigoPostal = CP_RECOLECCION_INTERNO;
  } else if (tipoEntrega === 'PUNTO_METRO') {
    codigoPostal = '';
    estacionMetro = String((payload && payload.estacion_metro) || '').trim();
  }

  return {
    nombre_raw: nombreCrudo,
    nombre_celda: sanitizarCelda_(nombreCrudo),
    nombre_texto: sanitizarParaTextoPlano_(nombreCrudo),
    tel_limpio: telLimpio,
    tel_celda: "'" + telLimpio,
    tipo_entrega: tipoEntrega,
    codigo_postal: codigoPostal,
    codigo_postal_celda: codigoPostal ? ("'" + codigoPostal) : '',
    estacion_metro_raw: estacionMetro,
    estacion_metro_celda: sanitizarCelda_(estacionMetro)
  };
}

function leerConfig_() {
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName('Configuracion');
  const cfg = {
    nombre_tienda: 'Bajío Sneakers',
    whatsapp: '525551975231',
    moneda: 'MXN',
    monedas_disponibles: 'MXN',
    minutos_apartado: MINUTOS_APARTADO_DEFAULT,
    gracia_minutos: GRACIA_MINUTOS,
    minimo_mayoreo: MINIMO_MAYOREO_DEFAULT,
    descuento_mayoreo: DESCUENTO_MAYOREO_DEFAULT,
    direccion_retiro: '1 Cda. de Benito Juárez Mz 1 Lt 3, San Lorenzo, Chimalhuacán, 56340, Estado de México',
    mapa_link_url: MAPA_LINK_DEFAULT,
    mapa_embed_url: MAPA_EMBED_DEFAULT,
    horarios: 'Confirmar por WhatsApp',
    zonas_cobertura: 'Chimalhuacán (retiro), Metro CDMX (a convenir), envíos en México',
    correo_contacto: '',
    facebook_url: '',
    instagram_url: '',
    url_escaparate: ''
  };
  if (!sheet) return cfg;

  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    const k = String(rows[i][0] || '').trim();
    const v = rows[i][1];
    if (!k || v === '' || v === null || v === undefined) continue;
    if (k === 'minutos_apartado' || k === 'minimo_mayoreo' || k === 'descuento_mayoreo' || k === 'gracia_minutos') {
      const n = Number(v);
      if (!isNaN(n)) cfg[k] = n;
    } else if (k === 'whatsapp') {
      cfg[k] = String(v).replace(/\D/g, '');
    } else {
      cfg[k] = String(v).trim();
    }
  }
  return cfg;
}

function asegurarColumnasPedidos_(pedidosSheet) {
  const headers = ['tipo_entrega', 'codigo_postal', 'estacion_metro', 'corte_liberacion'];
  const actualCols = pedidosSheet.getLastColumn();
  if (actualCols < COL_PED_CORTE_LIB) {
    pedidosSheet.getRange(1, COL_PED_TIPO_ENTREGA, 1, headers.length).setValues([headers]);
  }
}

function parseFecha_(val) {
  if (!val) return null;
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : val;
  }
  const d = new Date(val);
  return isNaN(d.getTime()) ? null : d;
}

function obtenerCorteLiberacion_(row) {
  const rawCorte = row[COL_PED_CORTE_LIB - 1];
  const corteDate = parseFecha_(rawCorte);
  if (corteDate) return corteDate;

  const expiraDate = parseFecha_(row[COL_PED_EXPIRA - 1]);
  if (expiraDate) {
    return new Date(expiraDate.getTime() + GRACIA_MINUTOS * 60000);
  }
  const creadoDate = parseFecha_(row[COL_PED_CREADO - 1]);
  if (creadoDate) {
    return new Date(creadoDate.getTime() + (MINUTOS_APARTADO_DEFAULT + GRACIA_MINUTOS) * 60000);
  }
  return null;
}

function parseDetalleItems_(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function obtenerEnviosPuntos_() {
  const sheet = getSpreadsheet_().getSheetByName('Envios_Puntos');
  if (!sheet) {
    return [
      { tipo: 'RECOLECCION', nombre: 'Recolección en local (San Lorenzo Chimalhuacán, 56340)', min_pares: 1, costo: 0, modo_validacion: 'AUTO', horario_nota: 'Confirmar horario por WhatsApp' },
      { tipo: 'PUNTO_METRO', nombre: 'Punto Metro CDMX (estación a convenir)', min_pares: 1, costo: 0, modo_validacion: 'ASESOR_WHATSAPP', horario_nota: 'Costo fijo $0 MXN; punto y horario a convenir con vendedor' },
      { tipo: 'ENVIO_PAQUETERIA', nombre: 'Envío por paquetería (CP obligatorio)', min_pares: 1, costo: null, modo_validacion: 'ASESOR_WHATSAPP', horario_nota: 'Costo según tarifa/cotización' }
    ];
  }
  const rows = sheet.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const [tipo, nombre, min_pares, costo, modo_validacion, horario_nota, activo] = rows[i];
    const esActivo = activo === true || String(activo).toUpperCase() === 'TRUE';
    if (!esActivo || !tipo || !nombre) continue;
    const tipoNorm = normalizarTipoEntrega_(tipo) || String(tipo).trim().toUpperCase();
    out.push({
      tipo: tipoNorm,
      nombre: String(nombre).trim(),
      min_pares: Number(min_pares || 1),
      costo: Number(costo || 0),
      modo_validacion: String(modo_validacion || 'AUTO').trim().toUpperCase(),
      horario_nota: String(horario_nota || '').trim()
    });
  }
  return out;
}

/**
 * Calcula las unidades comprometidas por SKU leyendo la hoja Pedidos:
 * - PENDIENTE activos (now < corte_liberacion)
 * - CONFIRMADO (aún no ENTREGADO)
 */
function calcularReservasPorSku_(pRows, now) {
  const ahoraMs = now.getTime();
  const pendientesPorSku = {};
  const confirmadosPorSku = {};
  const totalPorSku = {};

  for (let r = 1; r < pRows.length; r++) {
    const folio = String(pRows[r][COL_PED_FOLIO - 1] || '').trim();
    const estado = String(pRows[r][COL_PED_ESTADO - 1] || '').trim().toUpperCase();
    if (!folio) continue;

    if (estado === 'PENDIENTE') {
      const corteDate = obtenerCorteLiberacion_(pRows[r]);
      if (corteDate && ahoraMs >= corteDate.getTime()) continue;
      const items = parseDetalleItems_(pRows[r][COL_PED_DETALLE - 1]);
      items.forEach(item => {
        const sku = String((item && item.sku) || '').trim();
        const qty = Math.max(0, Math.floor(Number((item && item.cantidad) || 0)));
        if (sku && qty > 0) {
          pendientesPorSku[sku] = (pendientesPorSku[sku] || 0) + qty;
          totalPorSku[sku] = (totalPorSku[sku] || 0) + qty;
        }
      });
    } else if (estado === 'CONFIRMADO') {
      const items = parseDetalleItems_(pRows[r][COL_PED_DETALLE - 1]);
      items.forEach(item => {
        const sku = String((item && item.sku) || '').trim();
        const qty = Math.max(0, Math.floor(Number((item && item.cantidad) || 0)));
        if (sku && qty > 0) {
          confirmadosPorSku[sku] = (confirmadosPorSku[sku] || 0) + qty;
          totalPorSku[sku] = (totalPorSku[sku] || 0) + qty;
        }
      });
    }
  }

  return { pendientesPorSku, confirmadosPorSku, totalPorSku };
}

/**
 * Versión interna sin candado (para llamarse únicamente dentro de LockService).
 * Solo marca VENCIDO y libera stock_reservado cuando now >= corte_liberacion (TTL + 10 min gracia).
 */
function liberarReservasVencidasInterno_(ss, now) {
  const pedidosSheet = ss.getSheetByName('Pedidos');
  const invSheet = ss.getSheetByName('Inventario');
  if (!pedidosSheet || !invSheet) return { ok: true, liberados: 0, omitidos: 0, ejecutado_en: now.toISOString() };

  const lastRow = pedidosSheet.getLastRow();
  if (lastRow <= 1) return { ok: true, liberados: 0, omitidos: 0, ejecutado_en: now.toISOString() };

  const numCols = Math.max(COL_PED_CORTE_LIB, pedidosSheet.getLastColumn());
  const pRows = pedidosSheet.getRange(1, 1, lastRow, numCols).getValues();
  const ahoraMs = now.getTime();
  let liberados = 0;
  let omitidos = 0;

  for (let r = 1; r < pRows.length; r++) {
    const rowNum = r + 1;
    const folio = String(pRows[r][COL_PED_FOLIO - 1] || '').trim();
    const estado = String(pRows[r][COL_PED_ESTADO - 1] || '').trim().toUpperCase();
    if (!folio || estado !== 'PENDIENTE') continue;

    // Idempotencia: si ya tiene marca de vencido_en, normalizar estado sin volver a descontar
    if (String(pRows[r][COL_PED_VENCIDO_EN - 1] || '').trim()) {
      pedidosSheet.getRange(rowNum, COL_PED_ESTADO).setValue('VENCIDO');
      pRows[r][COL_PED_ESTADO - 1] = 'VENCIDO';
      omitidos++;
      continue;
    }

    const corteDate = obtenerCorteLiberacion_(pRows[r]);
    if (!corteDate) {
      omitidos++;
      continue;
    }

    if (ahoraMs < corteDate.getTime()) continue;

    pedidosSheet.getRange(rowNum, COL_PED_ESTADO).setValue('VENCIDO');
    pedidosSheet.getRange(rowNum, COL_PED_VENCIDO_EN).setValue(now);
    pRows[r][COL_PED_ESTADO - 1] = 'VENCIDO';
    pRows[r][COL_PED_VENCIDO_EN - 1] = now;
    liberados++;
  }

  if (liberados > 0 || omitidos > 0) {
    reconciliarStockReservadoInterno_(ss, now);
  }

  return { ok: true, liberados, omitidos, ejecutado_en: now.toISOString() };
}

function liberarReservasVencidas() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
    return { ok: false, motivo: 'LOCK_OCUPADO', error: MSG_LOCK_OCUPADO, liberados: 0, omitidos: 0 };
  }
  try {
    const ss = getSpreadsheet_();
    return liberarReservasVencidasInterno_(ss, new Date());
  } finally {
    lock.releaseLock();
  }
}

/**
 * Conciliación real por SKU (prohibido forzar stock_reservado = 0 globalmente).
 * Versión interna sin candado.
 */
function reconciliarStockReservadoInterno_(ss, now) {
  const pedidosSheet = ss.getSheetByName('Pedidos');
  const invSheet = ss.getSheetByName('Inventario');
  if (!invSheet || !pedidosSheet) {
    throw new Error('Faltan las pestañas Inventario o Pedidos.');
  }

  const pLastRow = pedidosSheet.getLastRow();
  const numCols = Math.max(COL_PED_CORTE_LIB, pedidosSheet.getLastColumn());
  const pRows = pLastRow > 1 ? pedidosSheet.getRange(1, 1, pLastRow, numCols).getValues() : [['']];
  const { pendientesPorSku, confirmadosPorSku, totalPorSku } = calcularReservasPorSku_(pRows, now);

  const iLastRow = invSheet.getLastRow();
  const skus = [];
  if (iLastRow > 1) {
    const iRows = invSheet.getRange(1, 1, iLastRow, 9).getValues();
    for (let r = 1; r < iRows.length; r++) {
      const sku = String(iRows[r][0] || '').trim();
      if (!sku) continue;
      const modelo = String(iRows[r][1] || '').trim();
      const tallaMx = String(iRows[r][4] || '').trim();
      const stockFisico = Math.max(0, Number(iRows[r][7] || 0));
      const reservadoPrevio = Math.max(0, Number(iRows[r][8] || 0));
      const reservadoReal = totalPorSku[sku] || 0;

      if (reservadoPrevio !== reservadoReal) {
        invSheet.getRange(r + 1, 9).setValue(reservadoReal);
      }

      skus.push({
        sku,
        modelo,
        talla_mx: tallaMx,
        stock_fisico: stockFisico,
        stock_reservado: reservadoReal,
        stock_disponible: Math.max(0, stockFisico - reservadoReal),
        pendientes_activos: pendientesPorSku[sku] || 0,
        confirmados_activos: confirmadosPorSku[sku] || 0,
        reservado_previo: reservadoPrevio
      });
    }
  }

  return {
    ok: true,
    ejecutado_en: now.toISOString(),
    skus
  };
}

function reconciliarStockReservado() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
    return { ok: false, motivo: 'LOCK_OCUPADO', error: MSG_LOCK_OCUPADO };
  }
  try {
    const ss = getSpreadsheet_();
    const now = new Date();
    liberarReservasVencidasInterno_(ss, now);
    return reconciliarStockReservadoInterno_(ss, now);
  } finally {
    lock.releaseLock();
  }
}

function obtenerCatalogo() {
  // Si el candado está libre se liberan vencidos; si está ocupado no bloqueamos la lectura del escaparate
  liberarReservasVencidas();
  const cfg = leerConfig_();
  const envios = obtenerEnviosPuntos_();
  const invSheet = getSpreadsheet_().getSheetByName('Inventario');
  const rows = invSheet ? invSheet.getDataRange().getValues() : [];
  const headers = rows.length > 0 ? rows[0].map(h => String(h || '').trim().toLowerCase()) : [];
  const idxOrigen = headers.indexOf('origen');
  const modelosMap = {};

  for (let i = 1; i < rows.length; i++) {
    const [
      sku, modelo, categoria, origen_badge, talla_mx,
      precio_menudeo, precio_anterior, stock_fisico, stock_reservado,
      orden, drive_file_id, activo
    ] = rows[i];

    const esActivo = activo === true || String(activo).toUpperCase() === 'TRUE';
    if (!esActivo || !sku || !modelo) continue;

    const disponible = Math.max(0, Number(stock_fisico || 0) - Number(stock_reservado || 0));
    const key = String(modelo).trim();

    if (!modelosMap[key]) {
      const imgUrl = drive_file_id
        ? `https://drive.google.com/thumbnail?id=${String(drive_file_id).trim()}&sz=w800`
        : '';
      modelosMap[key] = {
        modelo: key,
        categoria: String(categoria || '').trim(),
        origen_badge: String(origen_badge || '').trim(),
        origen: idxOrigen !== -1 ? String(rows[i][idxOrigen] || '').trim() : '',
        precio_menudeo: Number(precio_menudeo || 0),
        precio_anterior: precio_anterior ? Number(precio_anterior) : null,
        orden: Number(orden || 999),
        imagen: imgUrl,
        tallas: [],
        total_disponible: 0
      };
    }

    if (disponible > 0) {
      modelosMap[key].tallas.push({
        sku: String(sku).trim(),
        talla_mx: String(talla_mx).trim(),
        disponible: disponible
      });
      modelosMap[key].total_disponible += disponible;
    }
  }

  const modelos = Object.values(modelosMap)
    .filter(m => m.total_disponible > 0)
    .sort((a, b) => a.orden - b.orden);

  modelos.forEach(m => m.tallas.sort((a, b) => Number(a.talla_mx) - Number(b.talla_mx)));

  return {
    ok: true,
    config: cfg,
    envios_puntos: envios,
    actualizado: new Date().toISOString(),
    modelos
  };
}

function buscarPedidoPorIdempotencia_(pRows, key) {
  if (!key) return null;
  for (let r = 1; r < pRows.length; r++) {
    if (String(pRows[r][COL_PED_IDEM - 1] || '').trim() === key) {
      const detalle = parseDetalleItems_(pRows[r][COL_PED_DETALLE - 1]);
      const corteDate = obtenerCorteLiberacion_(pRows[r]);
      return {
        ok: true,
        deduplicado: true,
        folio: String(pRows[r][COL_PED_FOLIO - 1] || ''),
        estado: String(pRows[r][COL_PED_ESTADO - 1] || ''),
        vence_en: pRows[r][COL_PED_EXPIRA - 1] instanceof Date ? pRows[r][COL_PED_EXPIRA - 1].toISOString() : pRows[r][COL_PED_EXPIRA - 1],
        corte_liberacion: corteDate ? corteDate.toISOString() : null,
        total_pares: Number(pRows[r][COL_PED_PARES - 1] || 0),
        subtotal_base: Number(pRows[r][COL_PED_SUBTOTAL - 1] || 0),
        descuento_monto: Number(pRows[r][COL_PED_DESCUENTO - 1] || 0),
        total_final: Number(pRows[r][COL_PED_TOTAL - 1] || 0),
        tipo_entrega: String(pRows[r][COL_PED_TIPO_ENTREGA - 1] || ''),
        codigo_postal: String(pRows[r][COL_PED_CP - 1] || ''),
        estacion_metro: String(pRows[r][COL_PED_METRO - 1] || ''),
        detalle,
        whatsapp_url: String(pRows[r][COL_PED_WA - 1] || '')
      };
    }
  }
  return null;
}

function generarSiguienteFolio_(pRows, year) {
  let maxNum = 1000;
  const regex = /^#BJS-\d{4}-(\d+)$/;
  for (let r = 1; r < pRows.length; r++) {
    const f = String(pRows[r][COL_PED_FOLIO - 1] || '').trim();
    const m = f.match(regex);
    if (m) {
      const n = Number(m[1]);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  const next = String(maxNum + 1).padStart(4, '0');
  return `#BJS-${year}-${next}`;
}

function crearApartado(payload) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
    return { ok: false, motivo: 'LOCK_OCUPADO', error: MSG_LOCK_OCUPADO };
  }
  try {
    const ss = getSpreadsheet_();
    const invSheet = ss.getSheetByName('Inventario');
    const pedidosSheet = ss.getSheetByName('Pedidos');
    if (!invSheet || !pedidosSheet) {
      return { ok: false, error: 'Faltan las pestañas Inventario o Pedidos.' };
    }

    const now = new Date();
    asegurarColumnasPedidos_(pedidosSheet);
    liberarReservasVencidasInterno_(ss, now);

    const cfg = leerConfig_();
    const pLastRow = pedidosSheet.getLastRow();
    const pNumCols = Math.max(COL_PED_CORTE_LIB, pedidosSheet.getLastColumn());
    const pRows = pLastRow > 1 ? pedidosSheet.getRange(1, 1, pLastRow, pNumCols).getValues() : [['']];

    // Idempotencia ANTES de cualquier escritura
    const idempotencyKey = String((payload && payload.idempotency_key) || '').trim();
    const existente = buscarPedidoPorIdempotencia_(pRows, idempotencyKey);
    if (existente) return existente;

    // Validación de cliente y modalidad de entrega (CP obligatorio solo en ENVIO_PAQUETERIA)
    const datosCliente = validarClienteYEntrega_(payload);

    if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
      return { ok: false, error: 'El carrito está vacío.' };
    }

    // Lectura de precios y stock físico SIEMPRE desde Inventario (ignorar precios/totales del navegador)
    const iRows = invSheet.getDataRange().getValues();
    const invIndex = {};
    for (let r = 1; r < iRows.length; r++) {
      const sku = String(iRows[r][0] || '').trim();
      if (!sku) continue;
      if (invIndex[sku]) {
        return { ok: false, error: `SKU duplicado en Inventario: ${sku}` };
      }
      const esActivo = iRows[r][11] === true || String(iRows[r][11]).toUpperCase() === 'TRUE';
      if (!esActivo) continue;
      invIndex[sku] = {
        rowNum: r + 1,
        sku,
        modelo: String(iRows[r][1] || '').trim(),
        talla_mx: String(iRows[r][4] || '').trim(),
        precio: Number(iRows[r][5] || 0),
        stock_fisico: Math.max(0, Number(iRows[r][7] || 0))
      };
    }

    const consolidado = {};
    for (let i = 0; i < payload.items.length; i++) {
      const it = payload.items[i] || {};
      const sku = String(it.sku || '').trim();
      const qty = Math.floor(Number(it.cantidad || 0));
      if (!sku || qty <= 0 || isNaN(qty)) {
        return { ok: false, error: 'SKU o cantidad inválida.' };
      }
      consolidado[sku] = (consolidado[sku] || 0) + qty;
    }

    // Recalcular dentro del candado: disponible_real = stock_fisico - suma(PENDIENTE activos) - suma(CONFIRMADO)
    const { totalPorSku: reservadoRealPorSku } = calcularReservasPorSku_(pRows, now);

    const detalleFinal = [];
    let totalPares = 0;
    let subtotalBase = 0;

    const skusSolicitados = Object.keys(consolidado);
    for (let i = 0; i < skusSolicitados.length; i++) {
      const sku = skusSolicitados[i];
      const inv = invIndex[sku];
      if (!inv) {
        return { ok: false, error: `No existe o no está activo el SKU ${sku}.` };
      }
      const qty = consolidado[sku];
      const reservadoReal = reservadoRealPorSku[sku] || 0;
      const disponibleReal = Math.max(0, inv.stock_fisico - reservadoReal);
      if (qty > disponibleReal) {
        return {
          ok: false,
          motivo: 'STOCK_INSUFICIENTE',
          error: `Stock insuficiente para ${inv.modelo} talla ${inv.talla_mx}. Disponibles: ${disponibleReal}.`
        };
      }
      const importe = Number((qty * inv.precio).toFixed(2));
      totalPares += qty;
      subtotalBase = Number((subtotalBase + importe).toFixed(2));
      detalleFinal.push({
        sku: inv.sku,
        modelo: inv.modelo,
        talla_mx: inv.talla_mx,
        cantidad: qty,
        precio_unitario: inv.precio,
        importe
      });
    }

    // Mayoreo: 5% en pedidos de 6+ pares (o valor de Configuracion)
    const minMayoreo = Number(cfg.minimo_mayoreo || MINIMO_MAYOREO_DEFAULT);
    const pctMayoreo = Number(cfg.descuento_mayoreo || DESCUENTO_MAYOREO_DEFAULT);
    const aplicaMayoreo = totalPares >= minMayoreo;
    const descuentoMonto = aplicaMayoreo ? Number((subtotalBase * pctMayoreo).toFixed(2)) : 0;
    const totalFinal = Number((subtotalBase - descuentoMonto).toFixed(2));
    const requiereNegociacion = totalPares > UMBRAL_NEGOCIACION_PARES;

    let lineaEntrega = `Entrega: Recolección en local (${cfg.direccion_retiro}) — $0.00 MXN`;
    let lineaUbicacion = `Ubicación: ${cfg.mapa_link_url}`;
    if (datosCliente.tipo_entrega === 'PUNTO_METRO') {
      lineaEntrega = datosCliente.estacion_metro_raw
        ? `Entrega: Punto Metro CDMX (${datosCliente.estacion_metro_raw}) — $0.00 MXN fijo`
        : 'Entrega: Punto Metro CDMX (estación a convenir) — $0.00 MXN fijo';
    } else if (datosCliente.tipo_entrega === 'ENVIO_PAQUETERIA') {
      lineaEntrega = `Entrega: Envío por paquetería (CP ${datosCliente.codigo_postal}) — costo según tarifa/cotización`;
      lineaUbicacion = '';
    }

    const minutosApartado = Number(cfg.minutos_apartado || MINUTOS_APARTADO_DEFAULT);
    const expiraEn = new Date(now.getTime() + minutosApartado * 60000);
    const corteLiberacion = new Date(expiraEn.getTime() + GRACIA_MINUTOS * 60000);
    const folio = generarSiguienteFolio_(pRows, now.getFullYear());

    const lineas = detalleFinal.map(
      d => `• ${d.modelo} | Talla ${d.talla_mx} | x${d.cantidad} — $${d.importe.toFixed(2)}`
    ).join('\n');

    const pctLabel = Math.round(pctMayoreo * 100);
    const lineaDescuento = aplicaMayoreo
      ? `Descuento Mayoreo (${pctLabel}%): -$${descuentoMonto.toFixed(2)}`
      : `Descuento Mayoreo (${pctLabel}%): $0.00 (aplica en mayoreo ${minMayoreo} o más pares)`;

    const mensajeLineas = [
      `Hola ${cfg.nombre_tienda}, quiero confirmar mi apartado ${folio}:`,
      '',
      lineas,
      '',
      `Total de pares: ${totalPares}`,
      `Subtotal: $${subtotalBase.toFixed(2)}`,
      lineaDescuento,
      `Total estimado: $${totalFinal.toFixed(2)} ${cfg.moneda}`,
      ...(requiereNegociacion ? ['Nota: Pedido mayor a 20 pares — solicitar negociación de precio con asesor.'] : []),
      '',
      lineaEntrega,
      ...(lineaUbicacion ? [lineaUbicacion] : []),
      '',
      `Apartado válido por ${minutosApartado} minutos.`,
      `Nombre: ${datosCliente.nombre_texto}`,
      `Tel: ${datosCliente.tel_limpio}`
    ];
    const mensaje = mensajeLineas.join('\n');

    const waNumero = String(cfg.whatsapp || '').replace(/\D/g, '');
    const whatsappUrl = `https://wa.me/${waNumero}?text=${encodeURIComponent(mensaje)}`;

    pedidosSheet.appendRow([
      folio,
      now,
      expiraEn,
      'PENDIENTE',
      datosCliente.nombre_celda,
      datosCliente.tel_celda,
      totalPares,
      subtotalBase,
      descuentoMonto,
      totalFinal,
      JSON.stringify(detalleFinal),
      whatsappUrl,
      sanitizarCelda_(idempotencyKey),
      '',
      datosCliente.tipo_entrega,
      datosCliente.codigo_postal_celda,
      datosCliente.estacion_metro_celda,
      corteLiberacion
    ]);

    // Actualizar stock_reservado real por SKU (conciliación exacta dentro del candado)
    detalleFinal.forEach(item => {
      const inv = invIndex[item.sku];
      const nuevoReservado = (reservadoRealPorSku[item.sku] || 0) + item.cantidad;
      reservadoRealPorSku[item.sku] = nuevoReservado;
      invSheet.getRange(inv.rowNum, 9).setValue(nuevoReservado);
    });

    return {
      ok: true,
      deduplicado: false,
      folio,
      estado: 'PENDIENTE',
      creado_en: now.toISOString(),
      vence_en: expiraEn.toISOString(),
      corte_liberacion: corteLiberacion.toISOString(),
      minutos_apartado: minutosApartado,
      gracia_minutos: GRACIA_MINUTOS,
      total_pares: totalPares,
      aplica_mayoreo: aplicaMayoreo,
      descuento_pct: pctLabel,
      requiere_negociacion: requiereNegociacion,
      subtotal_base: subtotalBase,
      descuento_monto: descuentoMonto,
      total_final: totalFinal,
      tipo_entrega: datosCliente.tipo_entrega,
      codigo_postal: datosCliente.codigo_postal,
      estacion_metro: datosCliente.estacion_metro_raw,
      mapa_link_url: cfg.mapa_link_url,
      mapa_embed_url: cfg.mapa_embed_url,
      detalle: detalleFinal,
      whatsapp_url: whatsappUrl
    };
  } finally {
    lock.releaseLock();
  }
}

function cambiarEstadoPedidoInterno_(ss, folio, nuevoEstado, now) {
  const pedidosSheet = ss.getSheetByName('Pedidos');
  const invSheet = ss.getSheetByName('Inventario');
  if (!pedidosSheet || !invSheet) {
    return { ok: false, error: 'Faltan las pestañas Pedidos o Inventario.' };
  }

  const target = String(nuevoEstado || '').trim().toUpperCase();
  const folioBuscado = String(folio || '').trim();
  if (!folioBuscado) return { ok: false, error: 'Folio obligatorio.' };

  const lastRow = pedidosSheet.getLastRow();
  if (lastRow <= 1) return { ok: false, error: `Folio no encontrado: ${folioBuscado}` };

  const numCols = Math.max(COL_PED_CORTE_LIB, pedidosSheet.getLastColumn());
  const pRows = pedidosSheet.getRange(1, 1, lastRow, numCols).getValues();
  let pIdx = -1;
  for (let r = 1; r < pRows.length; r++) {
    if (String(pRows[r][COL_PED_FOLIO - 1] || '').trim() === folioBuscado) {
      pIdx = r;
      break;
    }
  }
  if (pIdx === -1) return { ok: false, error: `Folio no encontrado: ${folioBuscado}` };

  const pRowNum = pIdx + 1;
  const rowData = pRows[pIdx];
  const estadoActual = String(rowData[COL_PED_ESTADO - 1] || '').trim().toUpperCase();

  // Idempotencia: misma transición repetida no re-descuenta ni duplica efectos
  if (estadoActual === target) {
    return { ok: true, sin_cambios: true, folio: folioBuscado, estado: estadoActual };
  }

  // Máquina de estados estricta (AGENTS.md §7):
  // (nuevo) -> PENDIENTE
  // PENDIENTE -> CONFIRMADO (solo si no venció)
  // PENDIENTE -> VENCIDO (solo si now >= corte_liberacion)
  // PENDIENTE -> CANCELADO
  // CONFIRMADO -> ENTREGADO
  const transicionesValidas = {
    PENDIENTE: ['CONFIRMADO', 'VENCIDO', 'CANCELADO'],
    CONFIRMADO: ['ENTREGADO'],
    ENTREGADO: [],
    CANCELADO: [],
    VENCIDO: []
  };

  if (!(transicionesValidas[estadoActual] || []).includes(target)) {
    return {
      ok: false,
      motivo: 'TRANSICION_INVALIDA',
      error: `Transición no permitida: ${estadoActual} → ${target}`
    };
  }

  const corteDate = obtenerCorteLiberacion_(rowData);
  const ahoraMs = now.getTime();

  if (estadoActual === 'PENDIENTE' && target === 'CONFIRMADO') {
    if (corteDate && ahoraMs >= corteDate.getTime()) {
      return {
        ok: false,
        motivo: 'PEDIDO_VENCIDO',
        error: `No se puede confirmar ${folioBuscado}: el apartado ya superó su ventana de vencimiento y gracia.`
      };
    }
  }

  if (estadoActual === 'PENDIENTE' && target === 'VENCIDO') {
    if (corteDate && ahoraMs < corteDate.getTime()) {
      return {
        ok: false,
        motivo: 'AUN_EN_VIGENCIA_O_GRACIA',
        error: `No se puede marcar VENCIDO ${folioBuscado} antes de corte_liberacion (${corteDate.toISOString()}).`
      };
    }
  }

  const items = parseDetalleItems_(rowData[COL_PED_DETALLE - 1]);

  if (target === 'ENTREGADO') {
    const iRows = invSheet.getDataRange().getValues();
    const invMap = {};
    for (let r = 1; r < iRows.length; r++) {
      const sku = String(iRows[r][0] || '').trim();
      if (sku) invMap[sku] = { rowNum: r + 1, stockFisico: Number(iRows[r][7] || 0) };
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const inv = invMap[String(item.sku || '').trim()];
      const qty = Math.max(0, Math.floor(Number(item.cantidad || 0)));
      if (!inv) return { ok: false, error: `SKU no encontrado: ${item.sku}` };
      if (inv.stockFisico < qty) {
        return { ok: false, error: `Stock físico insuficiente para ${item.sku}.` };
      }
    }
    items.forEach(item => {
      const inv = invMap[String(item.sku || '').trim()];
      const qty = Math.max(0, Math.floor(Number(item.cantidad || 0)));
      invSheet.getRange(inv.rowNum, 8).setValue(Math.max(0, inv.stockFisico - qty));
    });
  }

  pedidosSheet.getRange(pRowNum, COL_PED_ESTADO).setValue(target);
  if (target === 'VENCIDO') {
    pedidosSheet.getRange(pRowNum, COL_PED_VENCIDO_EN).setValue(now);
  }

  // Conciliación real tras cualquier cambio de estado
  reconciliarStockReservadoInterno_(ss, now);

  return { ok: true, folio: folioBuscado, estado_anterior: estadoActual, estado_nuevo: target };
}

function confirmarPedido(folio) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
    return { ok: false, motivo: 'LOCK_OCUPADO', error: MSG_LOCK_OCUPADO };
  }
  try {
    return cambiarEstadoPedidoInterno_(getSpreadsheet_(), folio, 'CONFIRMADO', new Date());
  } finally {
    lock.releaseLock();
  }
}

function cancelarPedido(folio) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
    return { ok: false, motivo: 'LOCK_OCUPADO', error: MSG_LOCK_OCUPADO };
  }
  try {
    return cambiarEstadoPedidoInterno_(getSpreadsheet_(), folio, 'CANCELADO', new Date());
  } finally {
    lock.releaseLock();
  }
}

function cambiarEstadoPedido(folio, nuevoEstado) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
    return { ok: false, motivo: 'LOCK_OCUPADO', error: MSG_LOCK_OCUPADO };
  }
  try {
    return cambiarEstadoPedidoInterno_(getSpreadsheet_(), folio, nuevoEstado, new Date());
  } finally {
    lock.releaseLock();
  }
}

function obtenerDatosNegocioYQr(origen) {
  const cfg = leerConfig_();
  const tag = String(origen || 'qr_mostrador').trim();
  const baseUrl = cfg.url_escaparate || '';
  const sep = baseUrl.indexOf('?') === -1 ? '?' : '&';
  const enlaceConOrigen = baseUrl ? `${baseUrl}${sep}utm_source=${encodeURIComponent(tag)}` : '';
  const qrImagenUrl = enlaceConOrigen
    ? `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(enlaceConOrigen)}`
    : '';

  const waNumero = String(cfg.whatsapp || '').replace(/\D/g, '');
  return {
    ok: true,
    negocio: cfg.nombre_tienda,
    whatsapp_url: `https://wa.me/${waNumero}`,
    direccion_retiro: cfg.direccion_retiro,
    mapa_link_url: cfg.mapa_link_url,
    mapa_embed_url: cfg.mapa_embed_url,
    horarios: cfg.horarios || 'Confirmar por WhatsApp',
    zonas_cobertura: cfg.zonas_cobertura || 'Chimalhuacán / Metro CDMX / Envíos',
    moneda: cfg.moneda,
    monedas_disponibles: (cfg.monedas_disponibles || cfg.moneda || 'MXN')
      .split(',')
      .map(m => m.trim())
      .filter(Boolean),
    redes: { facebook: cfg.facebook_url || '', instagram: cfg.instagram_url || '' },
    origen: tag,
    enlace_escaparate: enlaceConOrigen,
    qr_imagen_url: qrImagenUrl
  };
}
