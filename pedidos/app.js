/* ==========================================================================
   BYE BYE — Carga de Pedidos con base compartida
   ==========================================================================
   Pedidos, inventario, precios importados y asociaciones se guardan en
   Supabase. El navegador conserva una copia de emergencia del borrador.
   ========================================================================== */

// --- Utilidades de texto -------------------------------------------------
function quitarAcentos(t) {
  return (t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function norm(t) {
  return quitarAcentos(String(t || "")).toLowerCase().trim();
}
function escaparHTML(t) {
  return String(t || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
// Similitud simple entre dos textos (para el asistente de matching):
// cuenta palabras en común ponderadas por longitud, 0..1.
function similitud(a, b) {
  const wa = norm(a).split(/\s+/).filter(Boolean);
  const wb = norm(b).split(/\s+/).filter(Boolean);
  if (!wa.length || !wb.length) return 0;
  let comunes = 0;
  wa.forEach(w => { if (wb.includes(w)) comunes++; });
  return (2 * comunes) / (wa.length + wb.length);
}

// --- Persistencia local ----------------------------------------------------
const LS = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
  }
};

const SUPABASE_URL = "https://gkjnmzjwipvklmasprbm.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_qtUYoJtLCRi_EUxnZaKjSQ_viHYK4QU";
const parametrosAuth = new URLSearchParams(location.hash.replace(/^#/, ""));
const tipoCallbackAuth = parametrosAuth.get("type");
const errorCallbackAuth = parametrosAuth.get("error_code");
const supabaseClient = window.supabase
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY)
  : null;
let usuarioSesion = null;
let perfilAplicacion = null;
let sesionPendienteNuevaClave = null;
const ROLES_PEDIDOS = new Set(["owner", "admin", "operator"]);
const ROLES_ADMIN = new Set(["owner", "admin"]);

function tieneRol(roles) {
  return Boolean(perfilAplicacion?.active && roles.has(perfilAplicacion.role));
}

function puedeEditarPedidos() { return tieneRol(ROLES_PEDIDOS); }
function puedeAdministrar() { return tieneRol(ROLES_ADMIN); }

let baseCompartidaLista = false;
let inventarioProductos = new Map();
let inventarioStock = [];
let inventarioMovimientos = [];
const CATALOGO_ELIMINADOS = new Set([239, 242, 246]);
// Versiones de nube anteriores al ingreso de WH3125. Una edición posterior
// desde Administración incrementa la versión y vuelve a tener prioridad.
const WH3125_STALE_CLOUD_VERSIONS = new Map([[154, 1], [163, 1], [172, 3], [178, 2], [190, 2]]);
let catalogoAdministradoFingerprint = "";
let sincronizandoCatalogoPedidos = false;

function fingerprintCatalogoAdministrado(filas) {
  // No dependemos solamente de `version`: una importación o reparación de
  // datos puede modificar el payload sin incrementarla. Incluir el contenido
  // hace que nombres, productos nuevos, curvas y opciones de compra se
  // refresquen siempre que cambien realmente en Administración.
  return JSON.stringify(filas.map(row => [Number(row.id), row.version || null, row.payload || null]));
}

function rutaImagenCatalogo(src) {
  if (!src) return "";
  return /^images\//.test(src) ? `../${src}` : src;
}

function galeriaCatalogoAdministrado(galeria) {
  if (!galeria?.sources?.length) return null;
  return {
    ...galeria,
    sources: galeria.sources.map(rutaImagenCatalogo),
    colorMap: { ...(galeria.colorMap || {}) },
    photoNumbers: [...(galeria.photoNumbers || [])],
    colorGalleryIndexByNormalizedColor: { ...(galeria.colorGalleryIndexByNormalizedColor || {}) }
  };
}

function opcionCatalogoAdministrado(opcion, producto) {
  const colores = opcion.colors?.length ? opcion.colors : (producto.colors || []);
  const galeria = galeriaCatalogoAdministrado(opcion.gallery?.sources?.length ? opcion.gallery : producto.gallery);
  return {
    ...opcion,
    codigo: opcion.orderNumber || producto.orderNumber || "",
    colores: [...colores],
    talles: [...(opcion.sizes || producto.sizes || [])],
    imagenes: galeria?.sources || [],
    galeria,
    formatoVenta: opcion.sourcePacking || opcion.label || "Formato no informado",
    packingType: opcion.packingType || "mixed-colors"
  };
}

function productoCatalogoAdministrado(row, anterior = null) {
  const producto = row.payload || {};
  const galeria = galeriaCatalogoAdministrado(producto.gallery);
  const imagenes = galeria?.sources || [];
  const restaurarCurvaMilan = Number(row.id) === 123;
  const conservarStockWh3125 = anterior && WH3125_STALE_CLOUD_VERSIONS.get(Number(row.id)) === row.version;
  const talles = conservarStockWh3125
    ? anterior.talles
    : (producto.sizes?.length ? producto.sizes : (restaurarCurvaMilan ? anterior?.talles : []));
  const packaging = conservarStockWh3125
    ? anterior.packaging
    : (producto.packaging?.rows?.length ? producto.packaging : (restaurarCurvaMilan ? anterior?.packaging : null));
  return {
    ...(anterior || {}),
    id: Number(row.id),
    codigo: producto.orderNumber || "",
    nombre: producto.name,
    categoria: producto.category || "",
    subcategoria: producto.subcategory || "",
    descripcion: producto.description || "",
    colores: [...(conservarStockWh3125 ? anterior.colores : (producto.colors || []))],
    coloresFueraDeStock: [...(conservarStockWh3125 ? anterior.coloresFueraDeStock : (producto.outOfStockColors || []))],
    talles: [...(talles || [])],
    imagenes,
    galeria,
    packaging: packaging || null,
    formatoVenta: conservarStockWh3125
      ? anterior.formatoVenta
      : (producto.sourcePacking || (producto.packingType === "single-color" ? "Caja por color" : "Caja surtida")),
    packingType: conservarStockWh3125 ? anterior.packingType : (producto.packingType || "mixed-colors"),
    purchaseOptions: (producto.purchaseOptions || []).map(opcion => opcionCatalogoAdministrado(opcion, producto)),
    enStock: conservarStockWh3125 ? anterior.enStock !== false : producto.inStock !== false,
    oculto: producto.isHidden === true || CATALOGO_ELIMINADOS.has(Number(row.id)),
    coleccion: producto.collection || "",
    cloudManaged: true,
    precioReferencia: anterior?.precioReferencia
  };
}

async function sincronizarCatalogoAdministrado() {
  if (!window.CatalogAPI?.configured) return false;
  const filas = await window.CatalogAPI.list();
  const fingerprint = fingerprintCatalogoAdministrado(filas);
  if (fingerprint === catalogoAdministradoFingerprint) return false;
  filas.forEach(row => {
    if (!Number.isSafeInteger(Number(row.id)) || !row.payload?.name) return;
    const indice = CATALOGO.findIndex(producto => producto.id === Number(row.id));
    const actualizado = productoCatalogoAdministrado(row, indice >= 0 ? CATALOGO[indice] : null);
    if (indice >= 0) CATALOGO[indice] = actualizado;
    else CATALOGO.push(actualizado);
  });
  catalogoAdministradoFingerprint = fingerprint;
  return true;
}

async function actualizarCatalogoPedidos() {
  if (sincronizandoCatalogoPedidos || document.hidden) return;
  sincronizandoCatalogoPedidos = true;
  try {
    if (!await sincronizarCatalogoAdministrado()) return;
    const itemSeleccionadoId = itemSeleccionado?.idItem;
    construirItems();
    pedidoItems = pedidoItems.map(normalizarItemPedido);
    itemSeleccionado = itemSeleccionadoId
      ? ITEMS.find(item => item.idItem === itemSeleccionadoId) || null
      : null;
    if (itemSeleccionado) {
      // Si la curva cambió mientras esta prenda estaba abierta, actualizarla
      // sin obligar a buscar y seleccionar el producto otra vez.
      actualizarFotoSeleccion();
      renderCurvaCaja(itemSeleccionado);
    }
    renderTablaPedido();
    actualizarBarraEstado();
    if (document.activeElement === elBuscador || elBuscador.value.trim()) actualizarResultadosBuscador();
  } catch (error) {
    console.warn("No se pudo actualizar el catálogo de pedidos.", error);
  } finally {
    sincronizandoCatalogoPedidos = false;
  }
}

function filasStockProducto(productId) {
  return inventarioStock.filter(fila => fila.product_id === productId);
}

function unidadesFilaPorCaja(fila) {
  const piezasDeclaradas = Number.parseInt(String(fila?.pieces ?? "").replace(/[^0-9].*$/, ""), 10);
  if (Number.isFinite(piezasDeclaradas) && piezasDeclaradas > 0) return piezasDeclaradas;
  return Object.values(fila?.sizePieces || {}).reduce((suma, valor) => suma + Number(valor || 0), 0);
}

function unidadesColorPorCaja(item) {
  const cantidades = {};
  ((item.packaging || {}).rows || []).forEach(fila => {
    cantidades[fila.color] = (cantidades[fila.color] || 0) + unidadesFilaPorCaja(fila);
  });
  return cantidades;
}

function asignacionesItem(item) {
  if (!item.productoId || !inventarioProductos.has(item.productoId)) return [];
  const producto = inventarioProductos.get(item.productoId);
  const cajas = Number(item.cajas || 0);
  if (producto.tracking_mode === "total") return [{ productId: item.productoId, variant: "TOTAL", quantity: cajas * Number(item.unidadesPorCaja || 0) }];
  const porColor = unidadesColorPorCaja(item);
  if (item.varianteStock && item.varianteStock !== "SURTIDO") {
    return [{ productId: item.productoId, variant: item.varianteStock, quantity: cajas * Number(porColor[item.varianteStock] || item.unidadesPorCaja || 0) }];
  }
  return Object.entries(porColor).map(([variant, unidades]) => ({ productId: item.productoId, variant, quantity: cajas * unidades }));
}

function asignacionesPedido(items = pedidoItems) {
  const acumuladas = new Map();
  items.flatMap(asignacionesItem).forEach(asignacion => {
    const clave = `${asignacion.productId}|${asignacion.variant}`;
    acumuladas.set(clave, { ...asignacion, quantity: (acumuladas.get(clave)?.quantity || 0) + asignacion.quantity });
  });
  return [...acumuladas.values()];
}

function disponibilidadAsignaciones(asignaciones) {
  return asignaciones.map(asignacion => {
    const fila = inventarioStock.find(stock => stock.product_id === asignacion.productId && stock.variant === asignacion.variant);
    const disponible = Math.max(0, Number(fila?.quantity || 0));
    return { ...asignacion, available: disponible, ok: Boolean(fila) && asignacion.quantity <= disponible };
  });
}

function estadoStockItem(item) {
  const asignaciones = disponibilidadAsignaciones(asignacionesItem(item));
  return { asignaciones, ok: asignaciones.length > 0 && asignaciones.every(fila => fila.ok) };
}

function inventarioCompatible(productoInventario) {
  const productoCatalogo = CATALOGO.find(producto => producto.id === Number(productoInventario.product_id));
  if (!productoCatalogo) return false;
  const codigoCatalogo = norm(productoCatalogo.codigo);
  const codigoInventario = norm(productoInventario.code);
  const codigosValidos = new Set([codigoCatalogo]);
  (productoCatalogo.purchaseOptions || []).forEach(opcion => {
    const codigoOpcion = norm(opcion.codigo || productoCatalogo.codigo);
    if (codigoOpcion) codigosValidos.add(codigoOpcion);
    if (codigoOpcion && opcion.label) codigosValidos.add(norm(`${codigoOpcion} ${opcion.label}`));
  });
  if (codigoCatalogo && codigoInventario) return codigosValidos.has(codigoInventario);
  return norm(productoCatalogo.nombre) === norm(productoInventario.name);
}

function productoIdInventarioParaOpcion(producto, opcion) {
  if (!opcion) return producto.id;
  const codigoOpcion = norm(opcion.codigo || producto.codigo);
  const codigoConFormato = norm(`${opcion.codigo || producto.codigo || ""} ${opcion.label || ""}`);
  const coincidenciaExacta = [...inventarioProductos.values()].find(inventario => {
    const codigoInventario = norm(inventario.code);
    return codigoInventario && (codigoInventario === codigoConFormato ||
      (codigoInventario === codigoOpcion && norm(inventario.name).includes(norm(opcion.label))));
  });
  return coincidenciaExacta?.product_id || producto.id;
}

function validarConsistenciaUnidades(items = pedidoItems) {
  for (const item of items) {
    if (!inventarioProductos.has(item.productoId)) continue;
    const facturadas = Number(item.cajas || 0) * Number(item.unidadesPorCaja || 0);
    const asignadas = asignacionesItem(item).reduce((suma, asignacion) => suma + Number(asignacion.quantity || 0), 0);
    if (facturadas !== asignadas) {
      return { ok: false, mensaje: `${item.nombre}: se facturan ${facturadas} unidades pero se descontarían ${asignadas} del stock.` };
    }
  }
  return { ok: true };
}

function validarStockPedido(items = pedidoItems) {
  const consistencia = validarConsistenciaUnidades(items);
  if (!consistencia.ok) return consistencia;
  const recuperables = new Map();
  const pedidoAnterior = pedidoActualId ? pedidosGuardados.find(pedido => pedido.id === pedidoActualId) : null;
  if (pedidoAnterior && !["", "Borrador", "Cancelado"].includes(pedidoAnterior.estado || "")) {
    (pedidoAnterior.stockAllocations || []).forEach(asignacion => {
      recuperables.set(`${asignacion.productId}|${asignacion.variant}`, Number(asignacion.quantity || 0));
    });
  }
  const disponibilidad = disponibilidadAsignaciones(asignacionesPedido(items)).map(fila => {
    const disponibleEfectivo = fila.available + (recuperables.get(`${fila.productId}|${fila.variant}`) || 0);
    return { ...fila, available: disponibleEfectivo, ok: fila.quantity <= disponibleEfectivo };
  });
  const sinStock = disponibilidad.find(fila => !fila.ok);
  if (!sinStock) return { ok: true };
  const producto = inventarioProductos.get(sinStock.productId);
  return {
    ok: false,
    mensaje: `${producto?.name || "El producto"} (${sinStock.variant}): se piden ${sinStock.quantity} unidades y quedan ${sinStock.available}.`
  };
}

function reservaStockPedido(items = pedidoItems) {
  const recuperables = new Map();
  const pedidoAnterior = pedidoActualId ? pedidosGuardados.find(pedido => pedido.id === pedidoActualId) : null;
  if (pedidoAnterior && !["", "Borrador", "Cancelado"].includes(pedidoAnterior.estado || "")) {
    (pedidoAnterior.stockAllocations || []).forEach(asignacion => {
      recuperables.set(`${asignacion.productId}|${asignacion.variant}`, Number(asignacion.quantity || 0));
    });
  }
  const reservadas = [];
  const faltantes = [];
  disponibilidadAsignaciones(asignacionesPedido(items)).forEach(fila => {
    const clave = `${fila.productId}|${fila.variant}`;
    const disponible = Math.max(0, fila.available + (recuperables.get(clave) || 0));
    const reservada = Math.min(fila.quantity, disponible);
    if (reservada > 0) reservadas.push({ productId: fila.productId, variant: fila.variant, quantity: reservada });
    if (reservada < fila.quantity) faltantes.push({
      productId: fila.productId,
      variant: fila.variant,
      quantity: fila.quantity - reservada,
      requested: fila.quantity,
      available: disponible
    });
  });
  return { reservadas, faltantes };
}

function itemSinStock(item, faltantes) {
  if (item.enStock === false) return true;
  const clavesItem = new Set(asignacionesItem(item).map(asignacion => `${asignacion.productId}|${asignacion.variant}`));
  return faltantes.some(faltante => clavesItem.has(`${faltante.productId}|${faltante.variant}`));
}

function normalizarItemPedido(item) {
  const catalogo = ITEMS.find(candidato =>
    (item.productoId && candidato.productoId === item.productoId && (!item.purchaseOptionId || candidato.purchaseOptionId === item.purchaseOptionId)) ||
    (item.codigo && candidato.codigo === item.codigo && norm(candidato.nombreBase || candidato.nombre) === norm(item.nombre)) ||
    (!item.codigo && norm(candidato.nombreBase || candidato.nombre) === norm(item.nombre))
  );
  if (!catalogo) return item;
  const normalizado = {
    ...item,
    productoId: catalogo.productoId,
    purchaseOptionId: catalogo.purchaseOptionId || item.purchaseOptionId || null,
    codigo: catalogo.codigo,
    nombre: catalogo.nombre,
    nombreBase: catalogo.nombreBase || catalogo.nombre,
    packaging: catalogo.packaging,
    colores: catalogo.colores,
    coloresProducto: catalogo.coloresProducto,
    galeria: catalogo.galeria || null,
    imagenes: catalogo.imagenes,
    coleccion: catalogo.coleccion || item.coleccion || "",
    descripcion: catalogo.descripcion || item.descripcion || "",
    categoria: catalogo.categoria || item.categoria || "",
    subcategoria: catalogo.subcategoria || item.subcategoria || "",
    formatoVenta: catalogo.formatoVenta,
    packingType: catalogo.packingType,
    enStock: catalogo.enStock
  };
  // La curva administrada es la fuente de verdad también para pedidos
  // abiertos o guardados: al cambiarla, actualiza las unidades por caja.
  const variante = normalizado.varianteStock;
  const filaVariante = variante && !["TOTAL", "SURTIDO"].includes(variante)
    ? (normalizado.packaging?.rows || []).find(fila => norm(fila.color) === norm(variante))
    : null;
  const unidadesCurva = filaVariante
    ? unidadesFilaPorCaja(filaVariante)
    : Number(normalizado.packaging?.totalPieces || 0) ||
      (normalizado.packaging?.rows || []).reduce((suma, fila) => suma + unidadesFilaPorCaja(fila), 0);
  if (unidadesCurva > 0) normalizado.unidadesPorCaja = unidadesCurva;
  const productoInventario = inventarioProductos.get(normalizado.productoId);
  if (productoInventario?.tracking_mode === "color" && normalizado.varianteStock) {
    const porColor = unidadesColorPorCaja(normalizado);
    normalizado.unidadesPorCaja = normalizado.varianteStock === "SURTIDO"
      ? Object.values(porColor).reduce((suma, cantidad) => suma + cantidad, 0)
      : Number(porColor[normalizado.varianteStock] || normalizado.unidadesPorCaja || 0);
  }
  // Nunca conservar una miniatura vieja o de modelo en un pedido guardado.
  normalizado.imagenes = imagenesPriorizadasPorColor(normalizado);
  return normalizado;
}

// Los precios editados al cargar un pedido nunca se conservan para pedidos
// futuros. Se limpia cualquier ajuste manual de versiones anteriores.
let preciosManuales = {};
LS.set("bb_precios_manuales", preciosManuales);
let preciosImportados = LS.get("bb_precios_importados", {});   // {codigo: {nombre,descripcion,precio,hoja,archivo}}
let matches = LS.get("bb_matches", { matches: {}, ignorados: [] }); // {matches:{prodId:codigo}, ignorados:[prodId]}

// Ajustes comerciales vigentes (10/09/2026). Se aplican sobre el catálogo
// embebido para que la búsqueda de pedidos refleje la disponibilidad actual.
const productosAgotados = new Set([163, 172, 174, 188]);
CATALOGO.forEach(producto => {
  if (productosAgotados.has(producto.id)) producto.enStock = false;
  if (producto.categoria === 'MUJER' && producto.subcategoria === 'Sweaters') {
    const talle = valor => valor === 'S/M' ? '1' : valor === 'M/L' ? '2' : valor;
    const grupos = [producto, ...(producto.purchaseOptions || [])];
    for (const grupo of grupos) {
      grupo.talles = (grupo.talles || []).map(talle);
      for (const fila of grupo.packaging?.rows || []) {
        fila.sizePieces = Object.fromEntries(Object.entries(fila.sizePieces || {}).map(([size, cantidad]) => [talle(size), cantidad]));
      }
    }
  }
});
const felipeHoodFur = CATALOGO.find(producto => producto.id === 70);
if (felipeHoodFur) {
  felipeHoodFur.enStock = true;
  felipeHoodFur.colores = ["Negro"];
  if (felipeHoodFur.packaging?.rows) {
    felipeHoodFur.packaging.rows = felipeHoodFur.packaging.rows.filter(fila => fila.color === "Negro");
    felipeHoodFur.packaging.totalPieces = felipeHoodFur.packaging.rows.reduce(
      (total, fila) => total + Object.values(fila.sizePieces || {}).reduce((suma, cantidad) => suma + Number(cantidad || 0), 0),
      0
    );
  }
}

// Las fichas infantiles nuevas usan una lámina de producto por artículo.
for (const id of [249, 250, 251, 253]) {
  const producto = CATALOGO.find(item => item.id === id);
  if (producto) producto.imagenes = [`images/prod_${id}_1.jpg?v=20260910-camperas-ninos`];
}

const richardHoodBlockBoys = CATALOGO.find(item => item.id === 249);
if (richardHoodBlockBoys) {
  richardHoodBlockBoys.imagenes = [1, 2, 3].map(numero => `images/prod_249_${numero}.jpg?v=20260910-01`);
}

const richardHoodBoys = CATALOGO.find(item => item.id === 250);
if (richardHoodBoys) {
  richardHoodBoys.imagenes = [1, 2, 3].map(numero => `images/prod_250_${numero}.jpg?v=20260910-01`);
}

const milanHoodTaffetaBoys = CATALOGO.find(item => item.id === 251);
if (milanHoodTaffetaBoys) {
  milanHoodTaffetaBoys.imagenes = [1, 2, 3, 4].map(numero => `images/prod_251_${numero}.jpg?v=20260910-01`);
  milanHoodTaffetaBoys.colores = milanHoodTaffetaBoys.colores.map(color => color === "Verde Oscuro" ? "Gris Oscuro" : color);
  milanHoodTaffetaBoys.packaging.rows = milanHoodTaffetaBoys.packaging.rows.map(fila => ({
    ...fila,
    color: fila.color === "Verde Oscuro" ? "Gris Oscuro" : fila.color
  }));
}

const harryHoodJacketBoys = CATALOGO.find(item => item.id === 252);
if (harryHoodJacketBoys) {
  harryHoodJacketBoys.imagenes = [1, 2, 3, 4].map(numero => `images/prod_252_${numero}.jpg?v=20260910-01`);
  harryHoodJacketBoys.colores = ["Verde/Azul", "Negro/Mostaza", "Azul/Rojo", "Verde/Gris"];
  harryHoodJacketBoys.packaging.totalPieces = 24;
  harryHoodJacketBoys.packaging.totalLabel = "6 piezas por color · 24 piezas totales";
  const curvaHarry = { "6": 1, "8": 1, "10": 1, "12": 1, "14": 1, "16": 1 };
  harryHoodJacketBoys.packaging.rows = harryHoodJacketBoys.colores.map(color => ({ color, sizePieces: { ...curvaHarry } }));
}

const corvelKidsUnisex = CATALOGO.find(item => item.id === 253);
if (corvelKidsUnisex) {
  corvelKidsUnisex.imagenes = [1, 2].map(numero => `images/prod_253_${numero}.jpg?v=20260910-01`);
}

const lustraGirls = CATALOGO.find(item => item.id === 254);
if (lustraGirls) {
  lustraGirls.imagenes = [1, 2, 3, 4].map(numero => `images/prod_254_${numero}.jpg?v=20260910-01`);
  lustraGirls.colores = lustraGirls.colores.map(color => color === "Morado" ? "Violeta" : color);
  lustraGirls.packaging.rows = lustraGirls.packaging.rows.map(fila => ({
    ...fila,
    color: fila.color === "Morado" ? "Violeta" : fila.color
  }));
}

const sweaterNala = CATALOGO.find(item => item.id === 227);
if (sweaterNala) {
  sweaterNala.packaging.totalPieces = 30;
  sweaterNala.packaging.totalLabel = "Caja surtida de 30 piezas";
}

// Al publicar una lista maestra nueva se elimina una sola vez la antigua
// caché local. La configuración compartida se carga después desde Supabase.
const VERSION_LISTA_MAESTRA = "2026-10-29-invierno-2027";
if (LS.get("bb_version_lista_maestra", "") !== VERSION_LISTA_MAESTRA) {
  preciosManuales = {};
  preciosImportados = {};
  matches = { matches: {}, ignorados: [] };
  LS.set("bb_precios_manuales", preciosManuales);
  LS.set("bb_precios_importados", preciosImportados);
  LS.set("bb_matches", matches);
  LS.set("bb_version_lista_maestra", VERSION_LISTA_MAESTRA);
}

function guardarPreciosManuales() { LS.set("bb_precios_manuales", preciosManuales); }
function guardarPreciosImportados() { LS.set("bb_precios_importados", preciosImportados); }
function guardarMatches() { LS.set("bb_matches", matches); }
let configuracionComercialCompartidaLista = false;

async function cargarConfiguracionComercialCompartida() {
  try {
    const [preciosRespuesta, matchesRespuesta] = await Promise.all([
      supabaseClient.from("price_list_items").select("code,name,description,price,sheet_name,source_file,updated_at"),
      supabaseClient.from("product_price_matches").select("product_id,code,ignored,updated_at")
    ]);
    if (preciosRespuesta.error || matchesRespuesta.error) {
      console.warn("La configuración comercial compartida todavía no está disponible.", preciosRespuesta.error || matchesRespuesta.error);
      return false;
    }
    preciosImportados = Object.fromEntries((preciosRespuesta.data || []).map(item => [item.code, {
      codigo: item.code,
      nombre: item.name || "",
      descripcion: item.description || "",
      precio: Number(item.price),
      hoja: item.sheet_name || "",
      archivo: item.source_file || "",
      fecha: item.updated_at
    }]));
    matches = { matches: {}, ignorados: [] };
    for (const item of matchesRespuesta.data || []) {
      if (item.ignored) matches.ignorados.push(item.product_id);
      else matches.matches[String(item.product_id)] = { codigo: item.code, fecha: item.updated_at };
    }
    guardarPreciosImportados();
    guardarMatches();
    configuracionComercialCompartidaLista = true;
    return true;
  } catch (error) {
    console.warn("No se pudo leer la configuración comercial compartida; se conserva la caché local.", error);
    return false;
  }
}

async function publicarPreciosImportadosCompartidos() {
  if (!puedeAdministrar()) throw new Error("Sólo una administradora puede actualizar la lista de precios.");
  const { error } = await supabaseClient.rpc("upsert_price_list_items", { p_items: Object.values(preciosImportados) });
  if (error) throw error;
  configuracionComercialCompartidaLista = true;
}

async function publicarMatchCompartido(productId, codigo, ignored) {
  if (!puedeAdministrar()) throw new Error("Sólo una administradora puede modificar asociaciones de precios.");
  const { error } = await supabaseClient.rpc("set_product_price_match", {
    p_product_id: Number(productId), p_code: codigo || null, p_ignored: Boolean(ignored)
  });
  if (error) throw error;
  configuracionComercialCompartidaLista = true;
}

// --- Construcción de la base unificada de ítems buscables ------------------
let ITEMS = [];

function construirItems() {
  const items = [];
  const articulosUsados = new Set();
  const codigosCatalogo = new Set();
  const nombresCatalogo = new Set();

  CATALOGO.forEach(p => {
    if (p.oculto || CATALOGO_ELIMINADOS.has(Number(p.id))) return;
    nombresCatalogo.add(norm(p.nombre));
    const matchGuardado = matches.matches[String(p.id)];
    let codigo = p.codigo || (matchGuardado ? (typeof matchGuardado === "string" ? matchGuardado : matchGuardado.codigo) : null);
    if (codigo) {
      codigosCatalogo.add(codigo);
      articulosUsados.add(`${codigo}|${norm(p.nombre)}`);
    }
    let precio = null, origen = null;
    if (p.precioReferencia) {
      // La referencia vinculada al producto tiene prioridad en los casos en
      // que un código se comparte entre prendas distintas.
      precio = p.precioReferencia.precio; origen = "referencia_nombre";
    } else if (codigo && preciosImportados[codigo] && preciosImportados[codigo].precio != null) {
      precio = preciosImportados[codigo].precio; origen = "importado";
    } else if (codigo && PRECIOS_BASE_MAP[codigo]) {
      precio = PRECIOS_BASE_MAP[codigo].precio; origen = "base";
    } else if (PRECIOS_POR_NOMBRE_MAP[norm(p.nombre)]) {
      precio = PRECIOS_POR_NOMBRE_MAP[norm(p.nombre)].precio; origen = "base_nombre";
    }

    const opcionesCompra = p.purchaseOptions?.length ? p.purchaseOptions : [null];
    opcionesCompra.forEach(opcion => {
      const productoIdInventario = productoIdInventarioParaOpcion(p, opcion);
      const filasInventario = filasStockProducto(productoIdInventario);
      const enStock = inventarioProductos.has(productoIdInventario)
        ? filasInventario.some(fila => Number(fila.quantity || 0) > 0)
        : p.enStock !== false;
      const codigoOpcion = opcion?.codigo || codigo;
      const nombreVisible = opcion ? `${p.nombre} · ${opcion.label}` : p.nombre;
      const coloresOpcion = opcion?.colores?.length ? opcion.colores : (p.colores || []);
      const formatoVenta = opcion?.formatoVenta || opcion?.label || p.formatoVenta || (p.packingType === "single-color" ? "Caja por color" : "Caja surtida");
      items.push({
        idItem: `prod:${p.id}${opcion ? `:${opcion.id}` : ""}`,
        productoId: productoIdInventario,
        purchaseOptionId: opcion?.id || null,
        codigo: codigoOpcion,
        nombre: nombreVisible,
        nombreBase: p.nombre,
        descripcion: p.descripcion,
        categoria: p.categoria,
        subcategoria: p.subcategoria,
        colores: coloresOpcion,
        coloresProducto: p.colores || coloresOpcion,
        talles: opcion?.talles?.length ? opcion.talles : (p.talles || []),
        imagenes: opcion?.imagenes?.length ? opcion.imagenes : (p.imagenes || []),
        galeria: opcion?.galeria || p.galeria || null,
        coleccion: p.coleccion || "",
        packaging: opcion?.packaging || p.packaging || null,
        formatoVenta,
        packingType: opcion?.packingType || p.packingType || "mixed-colors",
        precio,
        precioOrigen: origen,
        enStock,
        tieneFoto: (p.imagenes || []).length > 0,
        busqueda: norm(`${p.nombre} ${opcion?.label || ""} ${codigoOpcion || ""} ${p.subcategoria} ${p.descripcion} ${formatoVenta}`)
      });
    });
  });

  // Artículos de precio que no corresponden a un producto del catálogo.
  // Se deduplican por código + nombre (no sólo por código), porque algunos
  // códigos se usan para dos prendas distintas, como Tonara/Tonara Hood.
  const todosLosArticulos = {};
  const nombresPorCodigo = {};
  PRECIOS_BASE.forEach(art => {
    if (!nombresPorCodigo[art.codigo]) nombresPorCodigo[art.codigo] = new Set();
    nombresPorCodigo[art.codigo].add(norm(art.nombre));
  });
  PRECIOS_BASE.forEach(art => { todosLosArticulos[`${art.codigo}|${norm(art.nombre)}`] = art; });
  Object.values(preciosImportados).forEach(art => {
    if (art && art.codigo) todosLosArticulos[`${art.codigo}|${norm(art.nombre)}`] = art;
  });
  Object.entries(todosLosArticulos).forEach(([claveArticulo, art]) => {
    if (articulosUsados.has(claveArticulo)) return;
    const codigo = art.codigo;
    // Si el código ya está en el catálogo y la lista sólo tiene un nombre
    // para ese código, se trata de la misma prenda con una redacción distinta.
    // Sólo agregamos una opción adicional cuando la lista confirma que el
    // código se comparte entre prendas diferentes.
    if (codigosCatalogo.has(codigo) && (nombresPorCodigo[codigo]?.size || 0) <= 1) return;
    const precio = art.precio;
    const origen = "importado";
    items.push({
      idItem: "codigo:" + codigo,
      productoId: null,
      codigo,
      nombre: art.nombre || codigo,
      descripcion: art.descripcion || "",
      categoria: "",
      subcategoria: art.hoja || "",
      imagenes: [],
      precio,
      precioOrigen: origen,
      enStock: true,
      tieneFoto: false,
      busqueda: norm(`${art.nombre || ""} ${codigo} ${art.descripcion || ""}`)
    });
  });

  // Las listas también pueden traer prendas sin código. Se vinculan por su
  // nombre exacto y, si todavía no existen en el catálogo, quedan buscables
  // como artículos de precio para no perder la actualización.
  PRECIOS_POR_NOMBRE.forEach(art => {
    const nombreNormalizado = norm(art.nombre);
    if (!nombreNormalizado || nombresCatalogo.has(nombreNormalizado)) return;
    items.push({
      idItem: `nombre:${nombreNormalizado}`,
      productoId: null,
      codigo: "",
      nombre: art.nombre,
      descripcion: art.descripcion || "",
      categoria: "",
      subcategoria: art.hoja || "",
      imagenes: [],
      precio: art.precio,
      precioOrigen: "base_nombre",
      enStock: true,
      tieneFoto: false,
      busqueda: norm(`${art.nombre} ${art.descripcion || ""}`)
    });
  });

  ITEMS = items;
}

const PRECIOS_BASE_MAP = {};
PRECIOS_BASE.forEach(a => { PRECIOS_BASE_MAP[a.codigo] = a; });
const PRECIOS_POR_NOMBRE_MAP = {};
PRECIOS_POR_NOMBRE.forEach(a => { PRECIOS_POR_NOMBRE_MAP[norm(a.nombre)] = a; });

function buscarItems(consulta, limite = 25) {
  const q = norm(consulta);
  if (!q) return ITEMS.slice(0, limite);
  const palabras = q.split(/\s+/).filter(Boolean);
  let resultados = ITEMS.filter(it => palabras.every(p => it.busqueda.includes(p)));
  resultados.sort((a, b) => {
    if (a.enStock !== b.enStock) return a.enStock ? -1 : 1;
    const aPref = a.codigo && norm(a.codigo).startsWith(q) ? 0 : 1;
    const bPref = b.codigo && norm(b.codigo).startsWith(q) ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    const aFoto = a.tieneFoto ? 0 : 1, bFoto = b.tieneFoto ? 0 : 1;
    if (aFoto !== bFoto) return aFoto - bFoto;
    return a.nombre.localeCompare(b.nombre);
  });
  return resultados.slice(0, limite);
}

/* ==========================================================================
   BUSCADOR / AUTOCOMPLETADO
   ========================================================================== */
const elBuscador = document.getElementById("buscador");
const elResultados = document.getElementById("resultados");
let resultadosActuales = [];
let itemSeleccionado = null;

function renderResultados() {
  elResultados.innerHTML = "";
  resultadosActuales.forEach((it, i) => {
    const li = document.createElement("li");
    li.dataset.index = i;
    if (!it.enStock) li.classList.add("sin-stock");
    const spanNombre = document.createElement("span");
    spanNombre.textContent = it.nombre + (it.tieneFoto ? "" : "");
    const spanCodigo = document.createElement("span");
    spanCodigo.className = it.tieneFoto ? "codigo" : "codigo sinfoto";
    spanCodigo.textContent = !it.enStock
      ? `${it.codigo || "sin código"} · SIN STOCK`
      : (it.codigo || "sin código") + (it.tieneFoto ? "" : " · sin foto");
    li.appendChild(spanNombre);
    li.appendChild(spanCodigo);
    li.addEventListener("click", () => seleccionarItem(it));
    elResultados.appendChild(li);
  });
  elResultados.classList.toggle("visible", resultadosActuales.length > 0);
}

elBuscador.addEventListener("input", () => {
  actualizarResultadosBuscador();
});

function actualizarResultadosBuscador() {
  // El catálogo completo es suficientemente chico para mostrarlo sin paginar.
  // Esto también hace visibles las prendas creadas desde Administración con
  // IDs nuevos, que antes quedaban fuera del corte de los primeros 25 ítems.
  resultadosActuales = buscarItems(elBuscador.value, Math.max(ITEMS.length, 1));
  renderResultados();
}

elBuscador.addEventListener("focus", actualizarResultadosBuscador);

elBuscador.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && resultadosActuales.length) {
    e.preventDefault();
    const primero = elResultados.querySelector("li");
    if (primero) { primero.classList.add("activo"); primero.focus(); }
  } else if (e.key === "Enter" && resultadosActuales.length) {
    e.preventDefault();
    seleccionarItem(resultadosActuales[0]);
  }
});

function rutaImagen(imagenes) {
  return imagenes && imagenes.length ? imagenes[0] : null;
}

function indiceFotoVinculadaAColor(galeria, color) {
  if (!galeria || !color) return -1;
  const colorNormalizado = norm(color);
  const indicesDirectos = galeria.colorGalleryIndexByNormalizedColor || {};
  const claveDirecta = Object.keys(indicesDirectos).find(clave => norm(clave) === colorNormalizado);
  if (claveDirecta !== undefined) {
    const indice = Number(indicesDirectos[claveDirecta]);
    if (Number.isInteger(indice) && indice >= 0) return indice;
  }

  const mapaColores = galeria.colorMap || {};
  const claveColor = Object.keys(mapaColores).find(clave => norm(clave) === colorNormalizado);
  if (claveColor === undefined) return -1;
  const numeroFoto = Number(mapaColores[claveColor]);
  const numeros = (galeria.photoNumbers || []).map(Number);
  const indicePorNumero = numeros.indexOf(numeroFoto);
  return indicePorNumero >= 0 ? indicePorNumero : (numeroFoto > 0 ? numeroFoto - 1 : -1);
}

function esColorDemasiadoClaroParaPedido(color) {
  const normalizado = norm(color);
  const partes = normalizado.split(/[\/+,&-]+/).map(parte => parte.trim()).filter(Boolean);
  if (!partes.length) return 2;
  const oscuros = ["negro", "black", "marino", "navy", "chocolate", "marron", "cafe", "petroleo", "bordo", "oliva", "militar", "azul oscuro", "gris oscuro", "verde oscuro", "lila oscuro"];
  // Si una combinación incluye un tono oscuro (por ejemplo Blanco/Negro),
  // conserva contraste y sirve como foto identificatoria.
  if (oscuros.some(tono => normalizado.includes(tono))) return 0;
  const blancos = new Set(["blanco", "white", "off white", "offwhite", "blanco roto", "crudo", "marfil", "tiza"]);
  if (partes.every(parte => blancos.has(parte))) return 4;
  const muyClaros = ["beige", "arena", "celeste", "amarillo", "champagne", "avena", "manteca", "natural", "rosa palido", "rosa claro", "gris claro", "camel claro", "verde menta"];
  if (muyClaros.some(tono => normalizado.includes(tono))) return 3;
  if (normalizado.includes("melange") || normalizado.includes("pastel") || normalizado.includes("claro")) return 2;
  return 1;
}

function imagenesPriorizadasPorColor(item) {
  const galeria = item?.galeria;
  const imagenes = (galeria?.sources?.length ? galeria.sources : (item?.imagenes || [])).filter(Boolean);
  // Regla permanente de Notas: nunca usar fotos de modelo. Sólo se aceptan
  // imágenes que estén vinculadas a un botón de color del producto.
  if (!imagenes.length || !galeria) return [];
  const variante = item.varianteStock && !["TOTAL", "SURTIDO"].includes(item.varianteStock)
    ? item.varianteStock
    : null;
  const colores = [variante, ...(item.colores || []), ...(item.coloresProducto || [])]
    .filter((color, indice, lista) => color && lista.findIndex(otro => norm(otro) === norm(color)) === indice);
  colores.sort((a, b) => esColorDemasiadoClaroParaPedido(a) - esColorDemasiadoClaroParaPedido(b));
  const vinculadas = [];
  for (const color of colores) {
    const indice = indiceFotoVinculadaAColor(galeria, color);
    if (indice >= 0 && indice < imagenes.length && !vinculadas.some(foto => foto.src === imagenes[indice])) {
      vinculadas.push({ src: imagenes[indice], prioridad: esColorDemasiadoClaroParaPedido(color) });
    }
  }
  // Una prenda blanca sólo puede aparecer si literalmente no existe ninguna
  // foto de producto vinculada a otro color.
  const sinBlanco = vinculadas.filter(foto => foto.prioridad < 4);
  return (sinBlanco.length ? sinBlanco : vinculadas).map(foto => foto.src);
}

function actualizarFotoSeleccion() {
  if (!itemSeleccionado) return;
  document.getElementById("preview-foto").innerHTML = construirImgConFallback(
    imagenesPriorizadasPorColor(itemSeleccionado),
    `style="width:100%;height:100%;object-fit:contain"`,
    `<span class="sin">Sin imagen</span>`
  );
}

// Genera un <img> que va probando, EN ORDEN, todas las fotos candidatas de
// un producto (prod_X_1, prod_X_2, prod_X_3...) hasta encontrar una que
// realmente exista en la carpeta images/. Si ninguna existe, se reemplaza
// por el HTML de "placeholderHtml" (por ejemplo, un cartel "Sin imagen").
// Esto soluciona el caso de productos a los que les borraste/cambiaste la
// foto 1 pero sí tienen la 2, la 3, etc.
function construirImgConFallback(imagenes, atributosImg, placeholderHtml) {
  const lista = (imagenes || []).filter(Boolean);
  if (!lista.length) return placeholderHtml;
  const listaAttr = encodeURIComponent(JSON.stringify(lista));
  const placeholderAttr = encodeURIComponent(placeholderHtml);
  // La foto real se asigna después de analizar su contenido. Así evitamos
  // mostrar siquiera por un instante una prenda blanca mientras se decide
  // cuál de las variantes vinculadas representa mejor al producto.
  return `<img ${atributosImg} data-fotos="${listaAttr}" data-idx="0" data-placeholder="${placeholderAttr}" data-foto-pendiente="1" alt="" onerror="manejarErrorImagen(this)">`;
}

// La asociación color→foto sigue siendo la fuente de verdad para excluir
// modelos. Además verificamos los píxeles porque una asociación puede estar
// equivocada o desactualizada: la página no debe confiar ciegamente en que
// una foto marcada como "Negro" realmente muestre una prenda negra.
const PUNTAJE_FOTO_PEDIDO_CACHE = new Map();

async function puntajeFotoNoBlanca(src) {
  if (PUNTAJE_FOTO_PEDIDO_CACHE.has(src)) return PUNTAJE_FOTO_PEDIDO_CACHE.get(src);
  const promesa = (async () => {
    try {
      const respuesta = await fetch(src, { cache: "force-cache" });
      if (!respuesta.ok) return null;
      const blob = await respuesta.blob();
      const bitmap = await createImageBitmap(blob);
      const lado = 64;
      const canvas = document.createElement("canvas");
      canvas.width = lado;
      canvas.height = lado;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.clearRect(0, 0, lado, lado);
      const escala = Math.min(lado / bitmap.width, lado / bitmap.height);
      const ancho = bitmap.width * escala;
      const alto = bitmap.height * escala;
      ctx.drawImage(bitmap, (lado - ancho) / 2, (lado - alto) / 2, ancho, alto);
      if (bitmap.close) bitmap.close();
      const pixeles = ctx.getImageData(0, 0, lado, lado).data;
      let oscuros = 0;
      for (let i = 0; i < pixeles.length; i += 4) {
        if (pixeles[i + 3] < 32) continue;
        const luz = 0.2126 * pixeles[i] + 0.7152 * pixeles[i + 1] + 0.0722 * pixeles[i + 2];
        if (luz < 220) oscuros += 1;
        if (luz < 180) oscuros += 2;
        if (luz < 130) oscuros += 3;
      }
      // Se divide por el lienzo completo para que el fondo blanco o
      // transparente no haga parecer oscura a una prenda blanca pequeña.
      return oscuros / (lado * lado);
    } catch (error) {
      return null;
    }
  })();
  PUNTAJE_FOTO_PEDIDO_CACHE.set(src, promesa);
  return promesa;
}

async function priorizarFotosPorContenido(imagenes) {
  const lista = [...new Set((imagenes || []).filter(Boolean))];
  if (lista.length < 2 || typeof createImageBitmap !== "function") return lista;
  const puntajes = await Promise.all(lista.map(puntajeFotoNoBlanca));
  const evaluadas = lista.map((src, indice) => ({ src, indice, puntaje: puntajes[indice] }));
  // Si existe al menos una prenda con contraste real, las fotos visualmente
  // blancas se eliminan de la lista (no quedan siquiera como fallback).
  const noBlancas = evaluadas.filter(foto => foto.puntaje != null && foto.puntaje >= 0.12);
  return (noBlancas.length ? noBlancas : evaluadas)
    .sort((a, b) => {
      if (a.puntaje == null && b.puntaje == null) return a.indice - b.indice;
      if (a.puntaje == null) return 1;
      if (b.puntaje == null) return -1;
      return b.puntaje - a.puntaje || a.indice - b.indice;
    })
    .map(foto => foto.src);
}

async function hidratarFotoPedido(img) {
  if (!img?.dataset?.fotoPendiente || img.dataset.fotoCargando) return;
  img.dataset.fotoCargando = "1";
  let lista = [];
  try { lista = JSON.parse(decodeURIComponent(img.dataset.fotos || "[]")); } catch (error) { lista = []; }
  lista = await priorizarFotosPorContenido(lista);
  if (!img.isConnected) return;
  if (!lista.length) {
    manejarErrorImagen(img);
    return;
  }
  img.dataset.fotos = encodeURIComponent(JSON.stringify(lista));
  img.dataset.idx = "0";
  delete img.dataset.fotoPendiente;
  delete img.dataset.fotoCargando;
  img.src = lista[0];
}

function hidratarFotosPedidoEn(nodo) {
  if (nodo?.matches?.("img[data-foto-pendiente]")) hidratarFotoPedido(nodo);
  nodo?.querySelectorAll?.("img[data-foto-pendiente]").forEach(hidratarFotoPedido);
}

const observadorFotosPedido = new MutationObserver(cambios => {
  cambios.forEach(cambio => cambio.addedNodes.forEach(hidratarFotosPedidoEn));
});
observadorFotosPedido.observe(document.documentElement, { childList: true, subtree: true });
hidratarFotosPedidoEn(document);

// Se llama sola cuando una foto no carga: prueba la siguiente de la lista;
// si ya no quedan más, muestra el placeholder correspondiente.
function manejarErrorImagen(img) {
  let lista = [];
  try { lista = JSON.parse(decodeURIComponent(img.dataset.fotos || "[]")); } catch (e) { lista = []; }
  const idx = parseInt(img.dataset.idx || "0", 10) + 1;
  if (idx < lista.length) {
    img.dataset.idx = String(idx);
    img.onerror = () => manejarErrorImagen(img);
    img.src = lista[idx];
  } else {
    const tmp = document.createElement("div");
    tmp.innerHTML = decodeURIComponent(img.dataset.placeholder || "");
    img.replaceWith(...tmp.childNodes);
  }
}

function celdaFotoHTML(imagenes, claseImg, claseVacia) {
  return construirImgConFallback(
    imagenes,
    `class="${claseImg}"`,
    `<div class="${claseVacia}">Sin imagen</div>`
  );
}

function renderCurvaCaja(item) {
  const cont = document.getElementById("curva-caja");
  const labelUnidCaja = document.getElementById("label-unidcaja");
  const inputUnidCaja = document.getElementById("in-unidcaja");

  if (item && item.packaging && item.packaging.totalPieces) {
    inputUnidCaja.value = item.packaging.totalPieces;
    inputUnidCaja.readOnly = inventarioProductos.has(item.productoId);
    labelUnidCaja.classList.add("automatico");

    const rows = item.packaging.rows || [];
    // Juntamos todos los talles que aparecen en cualquier fila, en orden.
    const talles = [...(item.talles || [])];
    rows.forEach(r => Object.keys(r.sizePieces || {}).forEach(t => { if (!talles.includes(t)) talles.push(t); }));

    if (rows.length) {
      let thead = "<tr><th>Color</th>" + talles.map(t => `<th>${t}</th>`).join("") + "</tr>";
      let tbody = rows.map(r => {
        const celdas = talles.map(t => `<td>${r.sizePieces[t] || "–"}</td>`).join("");
        return `<tr><td>${r.color}</td>${celdas}</tr>`;
      }).join("");
      const tituloCaja = item.packingType === "single-color" || item.packaging.porColor
        ? `Caja por color: ${item.packaging.totalPieces} unidades · Indicá el color en la observación`
        : `Caja tipo sugerida: ${item.packaging.totalPieces} unidades`;
      cont.innerHTML = `<div class="titulo-curva">${tituloCaja}</div>
        <table><thead>${thead}</thead><tbody>${tbody}</tbody></table>`;
      cont.style.display = "block";
    } else {
      const tituloCaja = item.packingType === "single-color" || item.packaging.porColor
        ? `Caja por color: ${item.packaging.totalPieces} unidades · Indicá el color en la observación`
        : `Caja tipo sugerida: ${item.packaging.totalPieces} unidades`;
      cont.innerHTML = `<div class="titulo-curva">${tituloCaja}</div>`;
      cont.style.display = "block";
    }
  } else {
    inputUnidCaja.readOnly = false;
    labelUnidCaja.classList.remove("automatico");
    cont.style.display = "none";
    cont.innerHTML = "";
  }
}

function seleccionarItem(it) {
  itemSeleccionado = it;
  document.getElementById("preview-nombre").textContent = it.nombre;
  let textoCodigo = it.codigo ? it.codigo : "Sin código propio";
  if (!it.enStock) textoCodigo += " · SIN STOCK (se permite agregar igualmente)";
  if (!it.codigo && it.precioOrigen === "referencia_nombre") {
    textoCodigo += " · precio de referencia (vinculado por nombre, sin código de artículo todavía)";
  }
  document.getElementById("preview-codigo").textContent = textoCodigo;
  const colores = [...new Set((it.coloresProducto || it.colores || []).filter(Boolean))];
  const cartelColores = document.getElementById("preview-colores");
  cartelColores.innerHTML = colores.length
    ? `<strong>Colores disponibles:</strong> ${colores.map(escaparHTML).join(", ")}`
    : "<strong>Colores disponibles:</strong> sin información";
  cartelColores.classList.add("visible");
  const cartelFormato = document.getElementById("preview-formato");
  cartelFormato.innerHTML = `<strong>Formato de venta:</strong> ${escaparHTML(it.formatoVenta || "No informado")}`;
  cartelFormato.classList.add("visible");
  document.getElementById("preview-precio").value = it.precio != null ? it.precio.toFixed(2) : "";

  actualizarFotoSeleccion();

  elResultados.classList.remove("visible");
  renderCurvaCaja(it);
  renderSelectorStock(it);
  const observacionItem = document.getElementById("in-observacion-item");
  observacionItem.value = "";
  observacionItem.placeholder = it.packingType === "single-color" || it.packaging?.porColor
    ? `Obligatorio: indicá un color (${(it.colores || []).join(", ")})`
    : it.colores && it.colores.length
    ? `Colores disponibles: ${it.colores.join(", ")}`
    : "Ej.: Negro y beige; priorizar talle M";
  document.getElementById("in-cajas").focus();
  document.getElementById("in-cajas").select();
  recalcularUnidades();
}

function renderSelectorStock(item) {
  const panel = document.getElementById("selector-stock");
  const select = document.getElementById("in-stock-variante");
  const info = document.getElementById("stock-disponible");
  const producto = inventarioProductos.get(item.productoId);
  panel.style.display = "block";
  if (!producto) {
    select.innerHTML = '<option value="">Sin control de stock</option>';
    select.disabled = true;
    info.textContent = "Este producto todavía no figura en el inventario cargado.";
    return;
  }
  const filas = filasStockProducto(item.productoId);
  if (producto.tracking_mode === "total") {
    select.innerHTML = '<option value="TOTAL">Stock general</option>';
    select.value = "TOTAL";
    select.disabled = true;
    itemSeleccionado.varianteStock = "TOTAL";
  } else {
    select.innerHTML = '<option value="">Elegí una opción…</option><option value="SURTIDO">Caja surtida (según curva)</option>' +
      filas.map(fila => `<option value="${escaparHTML(fila.variant)}">${escaparHTML(fila.variant)}</option>`).join("");
    select.disabled = false;
  }
  const actualizar = () => {
    itemSeleccionado.varianteStock = select.value;
    actualizarFotoSeleccion();
    const porColor = unidadesColorPorCaja(itemSeleccionado);
    if (select.value && select.value !== "SURTIDO" && porColor[select.value]) {
      document.getElementById("in-unidcaja").value = porColor[select.value];
    } else if (itemSeleccionado.packaging?.totalPieces) {
      document.getElementById("in-unidcaja").value = itemSeleccionado.packaging.totalPieces;
    }
    recalcularUnidades();
  };
  select.onchange = actualizar;
  actualizar();
}

function actualizarDisponibilidadSeleccion() {
  const info = document.getElementById("stock-disponible");
  if (!itemSeleccionado || !inventarioProductos.has(itemSeleccionado.productoId)) return;
  const candidato = {
    ...itemSeleccionado,
    cajas: parseInt(document.getElementById("in-cajas").value || "0", 10) || 0,
    unidadesPorCaja: parseInt(document.getElementById("in-unidcaja").value || "0", 10) || 0
  };
  const estado = estadoStockItem(candidato);
  if (!estado.asignaciones.length) {
    info.textContent = candidato.varianteStock ? "No hay una curva válida para esta selección." : "Elegí una variante para ver la disponibilidad.";
    info.className = "stock-info stock-bajo";
    return;
  }
  const detalle = estado.asignaciones.map(f => `${f.variant}: pide ${f.quantity}, quedan ${f.available}`).join(" · ");
  info.textContent = estado.ok ? detalle : `SIN STOCK · ${detalle} · Se puede agregar igualmente.`;
  info.className = `stock-info ${estado.ok ? "stock-ok" : "stock-agotado"}`;
}

function recalcularUnidades() {
  const cajas = parseInt(document.getElementById("in-cajas").value || "0", 10) || 0;
  const unidCaja = parseInt(document.getElementById("in-unidcaja").value || "0", 10) || 0;
  document.getElementById("total-unid").textContent = `= ${cajas * unidCaja} unidad(es)`;
  actualizarDisponibilidadSeleccion();
}
document.getElementById("in-cajas").addEventListener("input", recalcularUnidades);
document.getElementById("in-unidcaja").addEventListener("input", recalcularUnidades);

["in-cajas", "in-unidcaja", "preview-precio"].forEach(id => {
  document.getElementById(id).addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); agregarItemAlPedido(); }
  });
});
document.getElementById("btn-agregar").addEventListener("click", agregarItemAlPedido);

/* ==========================================================================
   PEDIDO ACTUAL
   ========================================================================== */
let pedidoItems = [];
let pedidoActualId = null;
let pedidoConCambios = false;
let cargandoPedido = false;
const CLAVE_BORRADOR_ACTUAL = "bb_pedido_en_curso";
let pedidosGuardados = LS.get("bb_pedidos_guardados", []);
if (!Array.isArray(pedidosGuardados)) pedidosGuardados = [];

function marcarPedidoConCambios() {
  if (cargandoPedido) return;
  pedidoConCambios = true;
  document.getElementById("indicador-cambios").classList.remove("oculto");
  guardarPedidoEnCurso();
}

function marcarPedidoGuardado() {
  pedidoConCambios = false;
  document.getElementById("indicador-cambios").classList.add("oculto");
  localStorage.removeItem(CLAVE_BORRADOR_ACTUAL);
}

function guardarPedidoEnCurso() {
  if (cargandoPedido) return;
  LS.set(CLAVE_BORRADOR_ACTUAL, datosPedidoActual());
}

function claseEstado(estado) {
  return "estado-" + norm(estado).replace(/\s+/g, "-");
}

function actualizarEstiloEstado() {
  const select = document.getElementById("f-estado");
  select.className = `estado-pedido ${claseEstado(select.value)}`;
}

function datosPedidoActual() {
  const resumen = obtenerResumen();
  const stockPedido = reservaStockPedido();
  if (!pedidoActualId) pedidoActualId = crypto.randomUUID ? crypto.randomUUID() : `pedido-${Date.now()}`;
  return {
    id: pedidoActualId,
    numero: document.getElementById("f-numero").value.trim(),
    fecha: document.getElementById("f-fecha").value.trim(),
    cliente: document.getElementById("f-cliente").value.trim(),
    telefono: document.getElementById("f-telefono").value.trim(),
    transporte: document.getElementById("f-transporte").value.trim(),
    observaciones: document.getElementById("f-observaciones").value,
    estado: document.getElementById("f-estado").value,
    descuento: document.getElementById("in-descuento").value,
    envio: document.getElementById("in-envio").value,
    items: pedidoItems.map(item => ({ ...item, imagenes: [...(item.imagenes || [])] })),
    stockAllocations: stockPedido.reservadas,
    stockShortages: stockPedido.faltantes,
    total: resumen.total,
    actualizadoEn: new Date().toISOString()
  };
}

function filaPedido(pedido) {
  return {
    id: pedido.id,
    number: pedido.numero || `SIN-NUMERO-${pedido.id}`,
    customer: pedido.cliente || "",
    status: pedido.estado || "Borrador",
    order_date: null,
    payload: pedido,
    updated_at: pedido.actualizadoEn || new Date().toISOString()
  };
}

function numeroPedidoValido(numero) {
  return Boolean(numero) && !String(numero).startsWith("SIN-NUMERO-");
}

function siguienteNumeroPedido(numeros) {
  const mayor = numeros
    .map(numero => String(numero || "").trim())
    .filter(numero => /^\d+$/.test(numero))
    .reduce((maximo, numero) => Math.max(maximo, Number(numero)), 0);
  return String(mayor + 1).padStart(4, "0");
}

async function obtenerProximoNumeroPedido() {
  const numerosLocales = pedidosGuardados.map(pedido => pedido.numero);
  const { data, error } = await supabaseClient.from("orders").select("number");
  if (error) {
    console.warn("No se pudieron consultar los números compartidos; se usará la copia local.", error);
    return siguienteNumeroPedido(numerosLocales);
  }
  return siguienteNumeroPedido([
    ...numerosLocales,
    ...(data || []).map(fila => fila.number)
  ]);
}

async function recuperarPedidoGuardado(id) {
  const { data, error } = await supabaseClient.from("orders").select("payload").eq("id", id).maybeSingle();
  if (error) throw error;
  return data?.payload || null;
}

async function guardarPedidoActual({ silencioso = false } = {}) {
  if (!puedeEditarPedidos()) {
    alert("Tu cuenta tiene acceso de consulta y no puede guardar pedidos.");
    return null;
  }
  if (!baseCompartidaLista) {
    alert("La base compartida todavía no está conectada. Volvé a ingresar e intentá nuevamente.");
    return null;
  }
  const pedido = datosPedidoActual();
  const numeroIngresadoManualmente = numeroPedidoValido(pedido.numero);
  if (!numeroIngresadoManualmente) {
    pedido.numero = await obtenerProximoNumeroPedido();
    document.getElementById("f-numero").value = pedido.numero;
  }
  let data;
  let error;
  for (let intento = 0; intento < 3; intento++) {
    ({ data, error } = await supabaseClient.rpc("save_order_with_inventory", { p_order: pedido }));
    if (!error || error.code !== "23505" || numeroIngresadoManualmente) break;
    pedido.numero = await obtenerProximoNumeroPedido();
    document.getElementById("f-numero").value = pedido.numero;
  }
  if (error) {
    console.error(error);
    alert(error.code === "23505"
      ? "Ya existe otro pedido con ese número. Cambiá el número e intentá nuevamente."
      : `No se pudo guardar el pedido: ${error.message || "revisá la conexión e intentá nuevamente."}`);
    return null;
  }
  const respuesta = Array.isArray(data) ? data[0] : data;
  let pedidoGuardado = respuesta?.pedido || { ...pedido, numero: respuesta?.numero || pedido.numero };
  if (!numeroPedidoValido(pedidoGuardado.numero)) {
    try {
      pedidoGuardado = await recuperarPedidoGuardado(pedido.id) || pedidoGuardado;
    } catch (errorRecuperacion) {
      console.error("No se pudo recuperar el pedido recién guardado", errorRecuperacion);
    }
  }
  if (!numeroPedidoValido(pedidoGuardado.numero)) {
    alert("El pedido se guardó, pero la base no le asignó un número. Volvé a intentarlo antes de descargar el PDF.");
    return null;
  }
  pedidoActualId = pedidoGuardado.id;
  document.getElementById("f-numero").value = pedidoGuardado.numero || "";
  pedidosGuardados = [pedidoGuardado, ...pedidosGuardados.filter(item => item.id !== pedidoGuardado.id)];
  LS.set("bb_pedidos_guardados", pedidosGuardados);
  await cargarInventario();
  marcarPedidoGuardado();
  renderHistorialPedidos();
  if (!silencioso) alert(`Pedido ${pedidoGuardado.numero} guardado como ${pedidoGuardado.estado}.`);
  return pedidoGuardado;
}

function cargarPedidoGuardado(id) {
  const pedido = pedidosGuardados.find(item => item.id === id);
  if (!pedido) return;
  if (pedidoConCambios && !confirm("Hay cambios sin guardar. ¿Descartarlos y abrir otro pedido?")) return;
  cargandoPedido = true;
  pedidoActualId = pedido.id;
  document.getElementById("f-numero").value = pedido.numero || "";
  document.getElementById("f-fecha").value = pedido.fecha || "";
  document.getElementById("f-cliente").value = pedido.cliente || "";
  document.getElementById("f-telefono").value = pedido.telefono || "";
  document.getElementById("f-transporte").value = pedido.transporte || "";
  document.getElementById("f-observaciones").value = pedido.observaciones || "";
  document.getElementById("f-estado").value = pedido.estado || "Borrador";
  document.getElementById("in-descuento").value = pedido.descuento || 0;
  document.getElementById("in-envio").value = pedido.envio || 0;
  pedidoItems = (pedido.items || []).map(item => normalizarItemPedido({ ...item, imagenes: [...(item.imagenes || [])] }));
  actualizarEstiloEstado();
  renderTablaPedido();
  cargandoPedido = false;
  marcarPedidoGuardado();
  cerrarModal("modal-historial");
}

function nuevoPedido() {
  if (!puedeEditarPedidos()) return alert("Tu cuenta tiene acceso de consulta.");
  if (pedidoConCambios && !confirm("Hay cambios sin guardar. ¿Crear un pedido nuevo igualmente?")) return;
  cargandoPedido = true;
  pedidoActualId = null;
  pedidoItems = [];
  document.getElementById("f-numero").value = "";
  document.getElementById("f-fecha").value = new Date().toLocaleDateString("es-AR");
  ["f-cliente", "f-telefono", "f-transporte", "f-observaciones"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("f-estado").value = "Borrador";
  document.getElementById("in-descuento").value = 0;
  document.getElementById("in-envio").value = 0;
  actualizarEstiloEstado();
  renderTablaPedido();
  cargandoPedido = false;
  marcarPedidoGuardado();
}

function renderHistorialPedidos() {
  const lista = document.getElementById("lista-pedidos");
  if (!lista) return;
  const busqueda = norm(document.getElementById("buscar-pedidos").value);
  const estado = document.getElementById("filtrar-estado").value;
  const visibles = pedidosGuardados.filter(pedido =>
    (!busqueda || norm(`${pedido.numero} ${pedido.cliente}`).includes(busqueda)) &&
    (!estado || pedido.estado === estado)
  );
  lista.innerHTML = visibles.length ? visibles.map(pedido => `
    <div class="pedido-guardado">
      <div><strong>${escaparHTML(pedido.numero || "Sin número")} · ${escaparHTML(pedido.cliente || "Cliente sin completar")}</strong><div class="meta">${escaparHTML(pedido.fecha || "Sin fecha")} · <span class="${claseEstado(pedido.estado || "Borrador")}">${escaparHTML(pedido.estado || "Borrador")}</span> · ${(pedido.items || []).length} prendas · $${Number(pedido.total || 0).toFixed(2)}</div></div>
      <div class="acciones-registro"><button class="btn btn-acento" data-abrir-pedido="${pedido.id}">${puedeEditarPedidos() ? "Abrir y editar" : "Ver"}</button>${puedeAdministrar() ? `<button class="btn" data-borrar-pedido="${pedido.id}">Eliminar</button>` : ""}</div>
    </div>`).join("") : '<div id="estado-vacio">No hay pedidos que coincidan con la búsqueda.</div>';
  lista.querySelectorAll("[data-abrir-pedido]").forEach(btn => btn.addEventListener("click", () => cargarPedidoGuardado(btn.dataset.abrirPedido)));
  lista.querySelectorAll("[data-borrar-pedido]").forEach(btn => btn.addEventListener("click", async () => {
    const pedido = pedidosGuardados.find(item => item.id === btn.dataset.borrarPedido);
    if (!pedido || !confirm(`¿Eliminar el pedido ${pedido.numero || "sin número"}?`)) return;
    const { error } = await supabaseClient.rpc("delete_order_with_inventory", { p_order_id: pedido.id });
    if (error) {
      console.error(error);
      alert(`No se pudo eliminar el pedido: ${error.message || "error desconocido"}`);
      return;
    }
    pedidosGuardados = pedidosGuardados.filter(item => item.id !== pedido.id);
    LS.set("bb_pedidos_guardados", pedidosGuardados);
    await cargarInventario();
    renderHistorialPedidos();
  }));
}

function agregarItemAlPedido() {
  if (!puedeEditarPedidos()) return alert("Tu cuenta tiene acceso de consulta.");
  if (!itemSeleccionado) return;
  const cajas = parseInt(document.getElementById("in-cajas").value || "0", 10) || 0;
  const unidCaja = parseInt(document.getElementById("in-unidcaja").value || "0", 10) || 0;
  const precio = parseFloat((document.getElementById("preview-precio").value || "0").replace(",", ".")) || 0;
  const observacion = document.getElementById("in-observacion-item").value.trim();
  if (cajas <= 0 || unidCaja <= 0) return;
  const productoInventario = inventarioProductos.get(itemSeleccionado.productoId);
  if (productoInventario?.tracking_mode === "color" && !itemSeleccionado.varianteStock) {
    alert("Elegí el color o la opción de caja surtida antes de agregar el producto.");
    document.getElementById("in-stock-variante").focus();
    return;
  }
  const nuevoItem = {
    productoId: itemSeleccionado.productoId,
    codigo: itemSeleccionado.codigo,
    nombre: itemSeleccionado.nombre,
    nombreBase: itemSeleccionado.nombreBase || itemSeleccionado.nombre,
    imagenes: imagenesPriorizadasPorColor(itemSeleccionado),
    galeria: itemSeleccionado.galeria || null,
    coleccion: itemSeleccionado.coleccion || "",
    descripcion: itemSeleccionado.descripcion || "",
    categoria: itemSeleccionado.categoria || "",
    subcategoria: itemSeleccionado.subcategoria || "",
    enStock: itemSeleccionado.enStock,
    packaging: itemSeleccionado.packaging,
    purchaseOptionId: itemSeleccionado.purchaseOptionId || null,
    colores: [...(itemSeleccionado.colores || [])],
    coloresProducto: [...(itemSeleccionado.coloresProducto || itemSeleccionado.colores || [])],
    formatoVenta: itemSeleccionado.formatoVenta || "No informado",
    packingType: itemSeleccionado.packingType || "mixed-colors",
    varianteStock: itemSeleccionado.varianteStock || null,
    cajas, unidadesPorCaja: unidCaja, precioUnitario: precio, observacion
  };
  const validacion = validarStockPedido([...pedidoItems, nuevoItem]);
  if (productoInventario && !validacion.ok) {
    alert(`SIN STOCK: ${validacion.mensaje}\nLa prenda se agregará igualmente al pedido.`);
  }
  pedidoItems.push(nuevoItem);
  marcarPedidoConCambios();
  renderTablaPedido();
  limpiarSeleccion();
}

function limpiarSeleccion() {
  itemSeleccionado = null;
  document.getElementById("preview-nombre").textContent = "Ningún producto seleccionado";
  document.getElementById("preview-codigo").textContent = "";
  document.getElementById("preview-colores").textContent = "";
  document.getElementById("preview-colores").classList.remove("visible");
  document.getElementById("preview-formato").textContent = "";
  document.getElementById("preview-formato").classList.remove("visible");
  document.getElementById("preview-precio").value = "";
  document.getElementById("in-observacion-item").value = "";
  document.getElementById("in-observacion-item").placeholder = "Ej.: Negro y beige; priorizar talle M";
  document.getElementById("preview-foto").innerHTML = `<span class="sin">Sin<br>selección</span>`;
  document.getElementById("in-cajas").value = "1";
  document.getElementById("in-unidcaja").value = "1";
  document.getElementById("in-unidcaja").readOnly = false;
  document.getElementById("label-unidcaja").classList.remove("automatico");
  document.getElementById("curva-caja").style.display = "none";
  document.getElementById("curva-caja").innerHTML = "";
  document.getElementById("selector-stock").style.display = "none";
  document.getElementById("in-stock-variante").innerHTML = "";
  recalcularUnidades();
  elBuscador.value = "";
  resultadosActuales = [];
  renderResultados();
}

function renderTablaPedido() {
  const tbody = document.getElementById("tbody-pedido");
  tbody.innerHTML = "";
  document.getElementById("estado-vacio").style.display = pedidoItems.length ? "none" : "block";

  const faltantesStock = reservaStockPedido(pedidoItems).faltantes;
  pedidoItems.forEach((it, i) => {
    const unidTot = it.cajas * it.unidadesPorCaja;
    const subtotal = unidTot * it.precioUnitario;
    const coloresDisponibles = (it.coloresProducto || it.colores || []).join(", ") || "Sin información";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${celdaFotoHTML(imagenesPriorizadasPorColor(it), "miniatura", "miniatura-vacia")}</td>
      <td>${it.codigo || "-"}</td>
      <td>${escaparHTML(it.nombre)}${itemSinStock(it, faltantesStock) ? '<br><span class="etiqueta-sin-stock">SIN STOCK</span>' : ''}<br><span class="detalle-informativo"><strong>Venta:</strong> ${escaparHTML(it.formatoVenta || "No informado")}</span></td>
      <td><div class="colores-pedido"><strong>Colores disponibles</strong><span>${escaparHTML(coloresDisponibles)}</span></div></td>
      <td>${it.varianteStock ? `<strong>${escaparHTML(it.varianteStock === "SURTIDO" ? "Caja surtida" : it.varianteStock)}</strong><br>` : ""}<textarea class="observacion-item" data-idx="${i}" data-campo="observacion" placeholder="Observación">${escaparHTML(it.observacion || "")}</textarea></td>
      <td><input type="number" min="1" value="${it.cajas}" data-idx="${i}" data-campo="cajas" style="width:56px"></td>
      <td><input type="number" min="1" value="${it.unidadesPorCaja}" data-idx="${i}" data-campo="unidades" style="width:68px" ${it.packaging && inventarioProductos.has(it.productoId) ? "readonly" : ""}></td>
      <td><input type="number" step="0.01" value="${it.precioUnitario}" data-idx="${i}" data-campo="precio" style="width:74px"></td>
      <td>$${subtotal.toFixed(2)}</td>
      <td><button class="btn-borrar" data-idx="${i}">✕</button></td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("input[data-campo='cajas']").forEach(inp => {
    inp.addEventListener("change", e => {
      const idx = +e.target.dataset.idx;
      pedidoItems[idx].cajas = parseInt(e.target.value || "0", 10) || 0;
      const validacion = validarStockPedido(pedidoItems);
      if (!validacion.ok) {
        alert(`SIN STOCK: ${validacion.mensaje}\nLa cantidad se guardará igualmente.`);
      }
      marcarPedidoConCambios();
      renderTablaPedido();
    });
  });
  tbody.querySelectorAll("input[data-campo='unidades']").forEach(inp => {
    inp.addEventListener("input", e => {
      const idx = +e.target.dataset.idx;
      pedidoItems[idx].unidadesPorCaja = parseInt(e.target.value || "0", 10) || 0;
      const validacion = validarStockPedido(pedidoItems);
      if (!validacion.ok) {
        e.target.closest("tr").classList.add("fila-stock-invalido");
      }
      marcarPedidoConCambios();
      recalcularResumen();
      const tds = e.target.closest("tr").querySelectorAll("td");
      const unidTot = pedidoItems[idx].cajas * pedidoItems[idx].unidadesPorCaja;
      tds[8].textContent = "$" + (unidTot * pedidoItems[idx].precioUnitario).toFixed(2);
    });
  });
  tbody.querySelectorAll("input[data-campo='precio']").forEach(inp => {
    inp.addEventListener("input", e => {
      const idx = +e.target.dataset.idx;
      pedidoItems[idx].precioUnitario = parseFloat((e.target.value || "0").replace(",", ".")) || 0;
      marcarPedidoConCambios();
      recalcularResumen();
      const tds = e.target.closest("tr").querySelectorAll("td");
      const unidTot = pedidoItems[idx].cajas * pedidoItems[idx].unidadesPorCaja;
      tds[8].textContent = "$" + (unidTot * pedidoItems[idx].precioUnitario).toFixed(2);
    });
  });
  tbody.querySelectorAll("textarea[data-campo='observacion']").forEach(inp => {
    inp.addEventListener("input", e => {
      pedidoItems[+e.target.dataset.idx].observacion = e.target.value;
      marcarPedidoConCambios();
    });
  });
  tbody.querySelectorAll(".btn-borrar").forEach(btn => {
    btn.addEventListener("click", e => {
      pedidoItems.splice(+e.target.dataset.idx, 1);
      marcarPedidoConCambios();
      renderTablaPedido();
    });
  });

  recalcularResumen();
}

function obtenerResumen() {
  const subtotal = pedidoItems.reduce((acc, it) => acc + it.cajas * it.unidadesPorCaja * it.precioUnitario, 0);
  const totalUnidades = pedidoItems.reduce((acc, it) => acc + it.cajas * it.unidadesPorCaja, 0);
  const descuentoPct = parseFloat(document.getElementById("in-descuento").value || "0") || 0;
  const envio = parseFloat(document.getElementById("in-envio").value || "0") || 0;
  const montoDescuento = subtotal * (descuentoPct / 100);
  const total = subtotal - montoDescuento + envio;
  return { subtotal, totalUnidades, descuentoPct, envio, montoDescuento, total };
}

function recalcularResumen() {
  const r = obtenerResumen();
  document.getElementById("txt-subtotal").textContent = `Subtotal: $${r.subtotal.toFixed(2)}`;
  document.getElementById("txt-total-unidades").textContent = `TOTAL UNIDADES: ${r.totalUnidades}`;
  document.getElementById("txt-total").textContent = `TOTAL: $${r.total.toFixed(2)}`;
}
document.getElementById("in-descuento").addEventListener("input", recalcularResumen);
document.getElementById("in-envio").addEventListener("input", recalcularResumen);

document.getElementById("btn-vaciar").addEventListener("click", () => {
  if (pedidoItems.length && !confirm("¿Vaciar la selección actual?")) return;
  pedidoItems = [];
  marcarPedidoConCambios();
  renderTablaPedido();
});

/* ==========================================================================
   NÚMERO DE PEDIDO / DATOS DE CABECERA
   ========================================================================== */
document.getElementById("f-numero").value = "";
document.getElementById("f-numero").readOnly = false;
document.getElementById("f-numero").placeholder = "Automático o manual";
document.getElementById("f-fecha").value = new Date().toLocaleDateString("es-AR");

/* ==========================================================================
   GENERAR Y DESCARGAR PDF DIRECTAMENTE
   ========================================================================== */
let libreriasPdfCargadas = false;

function cargarScriptExterno(src) {
  return new Promise((resolve, reject) => {
    const existente = document.querySelector(`script[src="${src}"]`);
    if (existente) {
      if (existente.dataset.cargado === "si") resolve();
      else {
        existente.addEventListener("load", resolve, { once: true });
        existente.addEventListener("error", reject, { once: true });
      }
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => { script.dataset.cargado = "si"; resolve(); };
    script.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
    document.head.appendChild(script);
  });
}

async function cargarLibreriasPDF() {
  if (libreriasPdfCargadas && window.jspdf && window.jspdf.jsPDF) return;
  try {
    await cargarScriptExterno("vendor/jspdf.umd.min.js");
    await cargarScriptExterno("vendor/jspdf.plugin.autotable.min.js");
  } catch (error) {
    await cargarScriptExterno("https://unpkg.com/jspdf@2.5.2/dist/jspdf.umd.min.js");
    await cargarScriptExterno("https://unpkg.com/jspdf-autotable@3.8.4/dist/jspdf.plugin.autotable.min.js");
  }
  if (!window.jspdf || !window.jspdf.jsPDF) throw new Error("La librería de PDF no quedó disponible.");
  libreriasPdfCargadas = true;
}

function blobADataURL(blob) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(lector.result);
    lector.onerror = reject;
    lector.readAsDataURL(blob);
  });
}

function convertirFotoAPngTransparente(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const imagen = new Image();
    imagen.onload = () => {
      try {
        const maxDimension = 1200;
        const escala = Math.min(1, maxDimension / Math.max(imagen.naturalWidth, imagen.naturalHeight));
        const ancho = Math.max(1, Math.round(imagen.naturalWidth * escala));
        const alto = Math.max(1, Math.round(imagen.naturalHeight * escala));
        const canvas = document.createElement("canvas");
        canvas.width = ancho;
        canvas.height = alto;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(imagen, 0, 0, ancho, alto);

        // Elimina únicamente el fondo claro conectado con los bordes para
        // conservar los detalles interiores de las prendas blancas.
        const datos = ctx.getImageData(0, 0, ancho, alto);
        const pixeles = datos.data;
        const visitados = new Uint8Array(ancho * alto);
        const cola = new Int32Array(ancho * alto);
        let inicio = 0;
        let fin = 0;
        const agregar = indice => {
          if (visitados[indice]) return;
          const offset = indice * 4;
          const r = pixeles[offset];
          const g = pixeles[offset + 1];
          const b = pixeles[offset + 2];
          const maximo = Math.max(r, g, b);
          const minimo = Math.min(r, g, b);
          if (pixeles[offset + 3] === 0 || (minimo >= 225 && maximo - minimo <= 12)) {
            visitados[indice] = 1;
            cola[fin++] = indice;
          }
        };
        for (let x = 0; x < ancho; x++) {
          agregar(x);
          agregar((alto - 1) * ancho + x);
        }
        for (let y = 1; y < alto - 1; y++) {
          agregar(y * ancho);
          agregar(y * ancho + ancho - 1);
        }
        while (inicio < fin) {
          const indice = cola[inicio++];
          const x = indice % ancho;
          const y = Math.floor(indice / ancho);
          pixeles[indice * 4 + 3] = 0;
          if (x > 0) agregar(indice - 1);
          if (x + 1 < ancho) agregar(indice + 1);
          if (y > 0) agregar(indice - ancho);
          if (y + 1 < alto) agregar(indice + ancho);
        }
        ctx.putImageData(datos, 0, 0);
        resolve(canvas.toDataURL("image/png"));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    imagen.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("No se pudo procesar la foto del producto."));
    };
    imagen.src = url;
  });
}

async function primeraFotoDisponible(imagenes) {
  const fotosPriorizadas = await priorizarFotosPorContenido(imagenes);
  for (const src of fotosPriorizadas) {
    try {
      const respuesta = await fetch(src);
      if (!respuesta.ok) continue;
      const blob = await respuesta.blob();
      try {
        return await convertirFotoAPngTransparente(blob);
      } catch (error) {
        return await blobADataURL(blob);
      }
    } catch (e) { /* prueba la siguiente foto */ }
  }
  return null;
}

function nombreArchivoSeguro(texto) {
  return quitarAcentos(texto || "pedido")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "pedido";
}

function descripcionBrevePedido(item) {
  const descripcion = String(item?.descripcion || "").trim();
  if (descripcion) return descripcion;
  const vistos = new Set();
  const clasificacion = [item?.subcategoria, item?.categoria]
    .map(valor => String(valor || "").trim())
    .filter(valor => {
      const clave = norm(valor);
      if (!clave || vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    });
  return clasificacion.join(" · ") || "Producto del catálogo";
}

document.getElementById("btn-pdf").addEventListener("click", async () => {
  if (!pedidoItems.length) { alert("Agregá al menos un producto antes de generar el PDF."); return; }
  const cliente = document.getElementById("f-cliente").value.trim();
  if (!cliente) { alert("Ingresá el nombre del cliente / razón social."); return; }

  let numero = document.getElementById("f-numero").value.trim();
  if (!numeroPedidoValido(numero)) {
    const pedidoGuardado = await guardarPedidoActual({ silencioso: true });
    if (!pedidoGuardado) return;
    numero = pedidoGuardado.numero;
  }
  const fecha = document.getElementById("f-fecha").value.trim();
  const estadoPedido = document.getElementById("f-estado").value;
  const telefono = document.getElementById("f-telefono").value.trim();
  const transporte = document.getElementById("f-transporte").value.trim();
  const observaciones = document.getElementById("f-observaciones").value.trim();
  const r = obtenerResumen();

  const btnPdf = document.getElementById("btn-pdf");
  const textoOriginal = btnPdf.textContent;
  btnPdf.textContent = "Generando PDF…";
  btnPdf.disabled = true;

  try {
    await cargarLibreriasPDF();
    const fotos = await Promise.all(pedidoItems.map(it => primeraFotoDisponible(imagenesPriorizadasPorColor(it))));
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    const anchoPagina = doc.internal.pageSize.getWidth();
    const altoPagina = doc.internal.pageSize.getHeight();
    const margen = 12;
    const anchoContenido = anchoPagina - margen * 2;
    const bordeDerecho = anchoPagina - margen;
    doc.setProperties({
      title: `Pedido ${numero || "-"} - ${cliente}`,
      author: "BYE BYE Indumentaria",
      subject: "Nota de pedido mayorista"
    });

    doc.setFillColor(17, 17, 17);
    doc.roundedRect(margen, 10, anchoContenido, 27, 3, 3, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(18);
    doc.text("BYE BYE", 19, 22);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text("INDUMENTARIA · NOTA DE PEDIDO", 19, 29);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text("PEDIDO", anchoPagina - 20, 18, { align: "right" });
    doc.setFontSize(15);
    doc.text(numero || "-", anchoPagina - 20, 27, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(fecha || "-", anchoPagina - 20, 32, { align: "right" });

    doc.setTextColor(25, 25, 25);
    doc.setFillColor(246, 246, 244);
    doc.roundedRect(margen, 42, anchoContenido, 20, 2, 2, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(105, 105, 105);
    doc.text("CLIENTE", 17, 48);
    doc.text("TELÉFONO", 145, 48);
    doc.text("ESTADO", 238, 48);
    doc.setFontSize(9.5);
    doc.setTextColor(25, 25, 25);
    doc.text(cliente, 17, 55);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text(telefono || "-", 145, 55);
    doc.text(estadoPedido, 238, 55);
    doc.setFontSize(7.5);
    doc.setTextColor(95, 95, 95);
    doc.text(`Entrega / transporte: ${transporte || "-"}`, 17, 60);

    const cuerpo = pedidoItems.map(it => {
      const unidTot = it.cajas * it.unidadesPorCaja;
      const colorElegido = it.varianteStock && !["TOTAL", "SURTIDO"].includes(it.varianteStock) ? it.varianteStock : "";
      const colores = colorElegido || (it.coloresProducto || it.colores || []).join(", ") || "-";
      const coloresYObservacion = [colores, it.observacion && `Obs.: ${it.observacion}`].filter(Boolean).join("\n");
      const tipoCaja = !it.packaging
        ? "-"
        : (colorElegido || it.packingType === "single-color" || it.packaging.porColor ? "Caja por color" : "Caja surtida");
      return ["", it.codigo || "-", "", coloresYObservacion, tipoCaja, String(it.cajas), String(unidTot), `$${it.precioUnitario.toFixed(2)}`, `$${(unidTot * it.precioUnitario).toFixed(2)}`];
    });

    doc.autoTable({
      startY: 68,
      head: [["PRENDA", "CÓDIGO", "PRODUCTO", "COLORES", "TIPO DE CAJA", "CAJAS", "UNID.", "PRECIO", "SUBTOTAL"]],
      body: cuerpo,
      margin: { top: 20, left: 12, right: 12, bottom: 18 },
      tableWidth: anchoContenido,
      theme: "grid",
      showHead: "everyPage",
      rowPageBreak: "avoid",
      styles: { font: "helvetica", fontSize: 8, cellPadding: 2, valign: "middle", overflow: "linebreak", textColor: [55, 55, 55], lineColor: [222, 222, 218], lineWidth: 0.12, minCellHeight: 50 },
      headStyles: { fillColor: [22, 22, 22], textColor: [255, 255, 255], fontStyle: "bold", fontSize: 7, minCellHeight: 9, lineWidth: 0 },
      alternateRowStyles: { fillColor: [249, 249, 247] },
      columnStyles: {
        0: { cellWidth: 52 },
        1: { cellWidth: 20, fontStyle: "bold" },
        2: { cellWidth: 52 },
        3: { cellWidth: 40 },
        4: { cellWidth: 28 },
        5: { cellWidth: 14, halign: "center", fontStyle: "bold" },
        6: { cellWidth: 14, halign: "center" },
        7: { cellWidth: 23, halign: "right" },
        8: { cellWidth: 30, halign: "right", fontStyle: "bold" }
      },
      didParseCell(data) {
        if (data.section === "body" && data.column.index === 2) data.cell.text = [""];
      },
      didDrawCell(data) {
        if (data.section !== "body") return;
        if (data.column.index === 0) {
          const foto = fotos[data.row.index];
          if (!foto) return;
          try {
            const props = doc.getImageProperties(foto);
            const maxAncho = 48;
            const maxAlto = 46;
            const escala = Math.min(maxAncho / props.width, maxAlto / props.height);
            const ancho = props.width * escala;
            const alto = props.height * escala;
            doc.addImage(foto, data.cell.x + (data.cell.width - ancho) / 2, data.cell.y + (data.cell.height - alto) / 2, ancho, alto);
          } catch (e) { /* el PDF continúa aunque una foto no sea compatible */ }
        }
        if (data.column.index === 2) {
          const item = pedidoItems[data.row.index];
          if (!item) return;
          const anchoTexto = data.cell.width - 5;
          let cursorY = data.cell.y + 8;
          doc.setTextColor(20, 20, 20);
          doc.setFont("helvetica", "bold");
          doc.setFontSize(10.5);
          const lineasNombre = doc.splitTextToSize(item.nombre || "Prenda sin nombre", anchoTexto).slice(0, 3);
          doc.text(lineasNombre, data.cell.x + 2.5, cursorY);
          cursorY += lineasNombre.length * 4.5 + 2;
          const detalle = descripcionBrevePedido(item);
          if (detalle) {
            doc.setTextColor(95, 95, 95);
            doc.setFont("helvetica", "normal");
            doc.setFontSize(7.5);
            const lineasDetalle = doc.splitTextToSize(detalle, anchoTexto);
            const lineasDisponibles = Math.max(1, Math.floor((data.cell.y + data.cell.height - cursorY - 2) / 3.2));
            doc.text(lineasDetalle.slice(0, lineasDisponibles), data.cell.x + 2.5, cursorY);
          }
        }
      },
      didDrawPage(data) {
        if (data.pageNumber <= 1) return;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(25, 25, 25);
        doc.text("BYE BYE · NOTA DE PEDIDO", 12, 11);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(105, 105, 105);
        doc.text(`Pedido ${numero || "-"} · ${cliente}`, bordeDerecho, 11, { align: "right" });
        doc.setDrawColor(215, 215, 210);
        doc.line(margen, 14, bordeDerecho, 14);
      }
    });

    let y = doc.lastAutoTable.finalY + 7;
    const altoResumen = 25 + (r.descuentoPct ? 4 : 0) + (r.envio ? 4 : 0);
    const lineasObs = doc.splitTextToSize(observaciones || "Sin observaciones.", anchoContenido - 10);
    if (y + altoResumen + 11 + lineasObs.length * 4 > altoPagina - 19) { doc.addPage(); y = 20; }

    doc.setFillColor(246, 246, 244);
    doc.roundedRect(margen, y, anchoContenido, altoResumen, 2, 2, "F");
    doc.setTextColor(90, 90, 90);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text("RESUMEN DEL PEDIDO", 18, y + 7);
    doc.setFontSize(9);
    doc.setTextColor(35, 35, 35);
    doc.text(`${r.totalUnidades} UNIDADES`, 18, y + 15);
    let resumenY = y + 7;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text(`Subtotal  $${r.subtotal.toFixed(2)}`, anchoPagina - 20, resumenY, { align: "right" });
    resumenY += 4.5;
    if (r.descuentoPct) { doc.text(`Descuento (${r.descuentoPct}%)  -$${r.montoDescuento.toFixed(2)}`, anchoPagina - 20, resumenY, { align: "right" }); resumenY += 4.5; }
    if (r.envio) { doc.text(`Envío  $${r.envio.toFixed(2)}`, anchoPagina - 20, resumenY, { align: "right" }); resumenY += 4.5; }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text(`TOTAL  $${r.total.toFixed(2)}`, anchoPagina - 20, y + altoResumen - 6, { align: "right" });

    y += altoResumen + 7;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(45, 45, 45);
    doc.text("OBSERVACIONES PARA DEPÓSITO", 12, y);
    y += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(75, 75, 75);
    doc.text(lineasObs, 12, y);

    const totalPaginas = doc.getNumberOfPages();
    for (let pagina = 1; pagina <= totalPaginas; pagina++) {
      doc.setPage(pagina);
      doc.setFontSize(8);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(125, 125, 125);
      doc.text("BYE BYE Indumentaria", margen, altoPagina - 7);
      doc.text(`Página ${pagina} de ${totalPaginas}`, bordeDerecho, altoPagina - 7, { align: "right" });
    }
    doc.setTextColor(0);

    const archivo = `Pedido-${nombreArchivoSeguro(numero)}-${nombreArchivoSeguro(cliente)}.pdf`;
    doc.save(archivo);

  } catch (error) {
    console.error(error);
    alert("No se pudo generar el PDF. Revisá tu conexión a internet e intentá nuevamente.");
  } finally {
    btnPdf.textContent = textoOriginal;
    btnPdf.disabled = false;
  }
});

/* ==========================================================================
   IMPORTAR PRECIOS DESDE EXCEL (SheetJS, cargado sólo al usarlo)
   ========================================================================== */
const modalExcel = document.getElementById("modal-excel");
document.getElementById("btn-importar-excel").addEventListener("click", () => abrirModal("modal-excel"));

let sheetJsCargado = false;
function cargarSheetJS() {
  return new Promise((resolve, reject) => {
    if (sheetJsCargado || window.XLSX) { resolve(); return; }
    const script = document.createElement("script");
    script.src = "vendor/xlsx.full.min.js";
    script.onload = () => { sheetJsCargado = true; resolve(); };
    script.onerror = () => reject(new Error("No se pudo cargar la librería local de Excel."));
    document.head.appendChild(script);
  });
}

const CLAVES_CODIGO = ["art", "codigo", "cod.", "sku"];
const CLAVES_NOMBRE = ["nombre"];
const CLAVES_DESCRIPCION = ["descrip"];
const CLAVES_PRECIO = ["precio"];
const CLAVES_PRECIO_EXCLUIR = ["fob"];

function detectarFilaEncabezado(filas) {
  for (let i = 0; i < Math.min(15, filas.length); i++) {
    const celdas = (filas[i] || []).map(c => norm(c));
    const tieneCodigo = celdas.some(c => c && CLAVES_CODIGO.some(k => c.includes(k)));
    const tienePrecio = celdas.some(c => c && CLAVES_PRECIO.some(k => c.includes(k)) && !CLAVES_PRECIO_EXCLUIR.some(k => c.includes(k)));
    if (tieneCodigo && tienePrecio) return i;
  }
  return -1;
}

function mapearColumnas(filaEncabezado) {
  const mapa = {};
  filaEncabezado.forEach((celda, idx) => {
    const c = norm(celda);
    if (!c) return;
    if (mapa.codigo === undefined && CLAVES_CODIGO.some(k => c.includes(k))) mapa.codigo = idx;
    else if (mapa.nombre === undefined && CLAVES_NOMBRE.some(k => c.includes(k))) mapa.nombre = idx;
    else if (mapa.descripcion === undefined && CLAVES_DESCRIPCION.some(k => c.includes(k))) mapa.descripcion = idx;
    else if (mapa.precio === undefined && CLAVES_PRECIO.some(k => c.includes(k)) && !CLAVES_PRECIO_EXCLUIR.some(k => c.includes(k))) mapa.precio = idx;
  });
  return mapa;
}

function valorPrecio(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v;
  const t = String(v).trim().replace("$", "").replace(/\s/g, "").replace(",", ".");
  const n = parseFloat(t);
  return isNaN(n) ? null : n;
}

async function procesarArchivoExcel(file) {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: "array" });
  let importados = 0, sinPrecio = 0;
  const avisos = [];

  wb.SheetNames.forEach(nombreHoja => {
    const hoja = wb.Sheets[nombreHoja];
    const filas = XLSX.utils.sheet_to_json(hoja, { header: 1, defval: null });
    const idxEnc = detectarFilaEncabezado(filas);
    if (idxEnc === -1) {
      avisos.push(`Hoja "${nombreHoja}": no se detectó encabezado con código y precio. Se omite.`);
      return;
    }
    const mapa = mapearColumnas(filas[idxEnc]);
    if (mapa.codigo === undefined || mapa.precio === undefined) {
      avisos.push(`Hoja "${nombreHoja}": faltan columnas de código o precio. Se omite.`);
      return;
    }
    for (let i = idxEnc + 1; i < filas.length; i++) {
      const fila = filas[i];
      if (!fila || fila.every(c => c === null || c === "")) continue;
      let codigo = fila[mapa.codigo];
      if (codigo === null || codigo === undefined || String(codigo).trim() === "") continue;
      codigo = String(codigo).trim();
      const nombre = mapa.nombre !== undefined ? (fila[mapa.nombre] || "") : "";
      const descripcion = mapa.descripcion !== undefined ? (fila[mapa.descripcion] || "") : "";
      const precio = valorPrecio(fila[mapa.precio]);
      if (precio === null) {
        sinPrecio++;
        continue;
      }
      preciosImportados[codigo] = {
        codigo, nombre: String(nombre), descripcion: String(descripcion),
        precio, hoja: nombreHoja, archivo: file.name,
        fecha: new Date().toISOString()
      };
      importados++;
    }
  });

  guardarPreciosImportados();
  return { importados, sinPrecio, avisos };
}

document.getElementById("input-excel").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  const resultadoDiv = document.getElementById("resultado-excel");
  resultadoDiv.textContent = "Cargando librería de Excel…";
  try {
    await cargarSheetJS();
  } catch (err) {
    resultadoDiv.textContent = err.message;
    return;
  }
  resultadoDiv.textContent = "Procesando…";
  let resumen = [];
  for (const file of files) {
    try {
      const r = await procesarArchivoExcel(file);
      resumen.push(`• ${file.name}: ${r.importados} artículos importados (${r.sinPrecio} filas sin precio omitidas)` +
        (r.avisos.length ? "<br>&nbsp;&nbsp;⚠ " + r.avisos.join("<br>&nbsp;&nbsp;⚠ ") : ""));
    } catch (err) {
      resumen.push(`• ${file.name}: error al procesar (${err.message})`);
    }
  }
  try {
    await publicarPreciosImportadosCompartidos();
    resumen.push("✓ Lista compartida con todo el equipo");
  } catch (error) {
    resumen.push(`⚠ Los archivos se procesaron, pero no se pudieron compartir: ${escaparHTML(error.message || "error de conexión")}`);
  }
  resultadoDiv.innerHTML = resumen.join("<br><br>");
  construirItems();
  actualizarBarraEstado();
});

/* ==========================================================================
   ASISTENTE DE MATCHING
   ========================================================================== */
let matchPendientes = [];
let matchIndice = 0;

function productosPendientesDeMatch() {
  const asociados = new Set(Object.keys(matches.matches));
  const ignorados = new Set(matches.ignorados);
  return CATALOGO.filter(p => !p.codigo && !asociados.has(String(p.id)) && !ignorados.has(p.id));
}

function sugerirArticulos(producto, topN = 5) {
  const texto = `${producto.nombre} ${producto.subcategoria}`;
  const todos = [...Object.values(PRECIOS_BASE_MAP), ...Object.values(PRECIOS_POR_NOMBRE_MAP), ...Object.values(preciosImportados)];
  const candidatos = todos
    .filter(a => a.nombre || a.descripcion)
    .map(a => ({ ...a, score: similitud(texto, `${a.nombre} ${a.descripcion}`) }));
  candidatos.sort((a, b) => b.score - a.score);
  return candidatos.slice(0, topN);
}

document.getElementById("btn-matching").addEventListener("click", () => {
  matchPendientes = productosPendientesDeMatch();
  matchIndice = 0;
  abrirModal("modal-matching");
  mostrarMatchActual();
});

function mostrarMatchActual() {
  const progreso = document.getElementById("match-progreso");
  const sugerenciasDiv = document.getElementById("match-sugerencias");
  if (matchIndice >= matchPendientes.length) {
    progreso.textContent = "¡Listo! No quedan productos pendientes de asociar.";
    document.getElementById("match-nombre").textContent = "";
    document.getElementById("match-detalle").textContent = "";
    document.getElementById("match-foto").innerHTML = "";
    sugerenciasDiv.innerHTML = "";
    return;
  }
  const p = matchPendientes[matchIndice];
  progreso.textContent = `Producto ${matchIndice + 1} de ${matchPendientes.length} sin código`;
  document.getElementById("match-nombre").textContent = p.nombre;
  document.getElementById("match-detalle").textContent = `${p.categoria} · ${p.subcategoria}`;
  document.getElementById("match-foto").innerHTML = construirImgConFallback(
    p.imagenes,
    `style="width:100%;height:100%;object-fit:cover"`,
    `<span class="sin">Sin imagen</span>`
  );

  const sugerencias = sugerirArticulos(p);
  sugerenciasDiv.innerHTML = "";
  if (!sugerencias.length) {
    sugerenciasDiv.innerHTML = `<p style="font-size:13px;color:var(--tinta-suave)">No hay artículos parecidos importados todavía.</p>`;
  }
  sugerencias.forEach(s => {
    const div = document.createElement("div");
    div.className = "sugerencia";
    const precioTxt = s.precio != null ? `$${s.precio.toFixed(2)}` : "sin precio";
    div.innerHTML = `<span class="texto">${s.codigo} — ${s.nombre} (${precioTxt}) <span class="score">similitud ${Math.round(s.score * 100)}%</span></span>`;
    const btn = document.createElement("button");
    btn.className = "btn btn-acento";
    btn.textContent = "Usar este código";
    btn.addEventListener("click", async () => {
      try { await confirmarMatch(s.codigo); }
      catch (error) { alert(`No se pudo compartir la asociación: ${error.message}`); }
    });
    div.appendChild(btn);
    sugerenciasDiv.appendChild(div);
  });
  document.getElementById("match-manual").value = "";
}

async function confirmarMatch(codigo) {
  const p = matchPendientes[matchIndice];
  await publicarMatchCompartido(p.id, codigo, false);
  matches.matches[String(p.id)] = { codigo, fecha: new Date().toISOString() };
  matches.ignorados = matches.ignorados.filter(id => id !== p.id);
  guardarMatches();
  construirItems();
  matchIndice++;
  mostrarMatchActual();
}
document.getElementById("match-confirmar-manual").addEventListener("click", async () => {
  const codigo = document.getElementById("match-manual").value.trim();
  if (!codigo) return;
  try { await confirmarMatch(codigo); }
  catch (error) { alert(`No se pudo compartir la asociación: ${error.message}`); }
});
document.getElementById("match-omitir").addEventListener("click", () => {
  matchIndice++; mostrarMatchActual();
});
document.getElementById("match-ignorar").addEventListener("click", async () => {
  const p = matchPendientes[matchIndice];
  try { await publicarMatchCompartido(p.id, null, true); }
  catch (error) { return alert(`No se pudo compartir la decisión: ${error.message}`); }
  if (!matches.ignorados.includes(p.id)) matches.ignorados.push(p.id);
  guardarMatches();
  construirItems();
  matchIndice++;
  mostrarMatchActual();
});

/* ==========================================================================
   MODALES / BARRA DE ESTADO
   ========================================================================== */
function abrirModal(id) { document.getElementById(id).classList.add("abierto"); }
function cerrarModal(id) { document.getElementById(id).classList.remove("abierto"); }
document.querySelectorAll("[data-cerrar]").forEach(btn => {
  btn.addEventListener("click", () => cerrarModal(btn.dataset.cerrar));
});
document.querySelectorAll(".modal-overlay").forEach(overlay => {
  overlay.addEventListener("click", e => { if (e.target === overlay) overlay.classList.remove("abierto"); });
});

/* ==========================================================================
   RESTABLECER PRECIOS Y ASOCIACIONES COMPARTIDAS
   ========================================================================== */
document.getElementById("btn-reset").addEventListener("click", async () => {
  const detalle = [];
  if (Object.keys(preciosImportados).length) detalle.push(`${Object.keys(preciosImportados).length} artículo(s) de Excel compartidos`);
  const nMatches = Object.keys(matches.matches || {}).length;
  const nIgnorados = (matches.ignorados || []).length;
  if (nMatches || nIgnorados) detalle.push(`${nMatches} match(es) y ${nIgnorados} producto(s) marcado(s) como "sin match"`);

  if (!detalle.length) {
    alert("No hay datos compartidos para restablecer. Ya estás usando los precios base del sistema.");
    return;
  }

  const mensaje =
    "Esto va a borrar para todo el equipo:\n\n- " + detalle.join("\n- ") +
    "\n\nDespués de esto se usarán únicamente los precios que ya vienen cargados " +
    "en el archivo. ¿Confirmás?";
  if (!confirm(mensaje)) return;

  const { error } = await supabaseClient.rpc("clear_commercial_config");
  if (error) return alert(`No se pudo restablecer la configuración compartida: ${error.message}`);

  preciosManuales = {};
  preciosImportados = {};
  matches = { matches: {}, ignorados: [] };
  guardarPreciosManuales();
  guardarPreciosImportados();
  guardarMatches();
  construirItems();
  actualizarBarraEstado();
  limpiarSeleccion();
  alert("Listo. Se restablecieron los precios y matches para todo el equipo.");
});

function actualizarBarraEstado() {
  const catalogoVisible = CATALOGO.filter(p => !p.oculto && !CATALOGO_ELIMINADOS.has(Number(p.id)));
  const enStock = catalogoVisible.filter(p => p.enStock !== false);
  const sinStock = catalogoVisible.length - enStock.length;
  const conFoto = enStock.filter(p => (p.imagenes || []).length > 0).length;
  const conCodigo = enStock.filter(p => p.codigo).length;
  const totalArticulosPrecio = Object.keys({ ...PRECIOS_BASE_MAP, ...preciosImportados }).length + Object.keys(PRECIOS_POR_NOMBRE_MAP).length;
  document.getElementById("barra-estado").textContent =
    `Catálogo: ${catalogoVisible.length} productos totales · ${enStock.length} en stock (${conFoto} con foto, ${conCodigo} con código) · ` +
    `${sinStock} sin stock · Precios cargados: ${totalArticulosPrecio} códigos`;
}

/* ==========================================================================
   BASE COMPARTIDA
   ========================================================================== */

async function cargarInventario() {
  const [{ data: productos, error: errorProductos }, { data: stock, error: errorStock }, { data: movimientos, error: errorMovimientos }] = await Promise.all([
    supabaseClient.from("inventory_products").select("*").order("name"),
    supabaseClient.from("inventory_stock").select("*"),
    supabaseClient.from("inventory_movements").select("*").order("created_at", { ascending: false }).limit(100)
  ]);
  if (errorProductos) throw errorProductos;
  if (errorStock) throw errorStock;
  if (errorMovimientos) throw errorMovimientos;
  const productosCompatibles = (productos || []).filter(producto => {
    const compatible = inventarioCompatible(producto);
    if (!compatible) console.warn("Se ignoró una vinculación de inventario incompatible", producto);
    return compatible;
  });
  inventarioProductos = new Map(productosCompatibles.map(producto => [producto.product_id, producto]));
  inventarioStock = (stock || []).filter(fila => inventarioProductos.has(fila.product_id));
  inventarioMovimientos = movimientos || [];
  construirItems();
  renderStock();
}

function estadoFilaStock(fila) {
  const cantidad = Number(fila.quantity || 0);
  const inicial = Number(fila.initial_quantity || 0);
  if (cantidad <= 0) return { clave: "agotado", texto: "Agotado", clase: "stock-agotado" };
  if (inicial > 0 && cantidad / inicial < 0.10) return { clave: "bajo", texto: "Stock bajo", clase: "stock-bajo" };
  return { clave: "ok", texto: "Disponible", clase: "stock-ok" };
}

function renderStock() {
  const tbody = document.getElementById("tabla-stock");
  if (!tbody) return;
  const busqueda = norm(document.getElementById("buscar-stock").value);
  const filtro = document.getElementById("filtrar-stock").value;
  const filas = inventarioStock.map(fila => ({ ...fila, producto: inventarioProductos.get(fila.product_id) })).filter(fila => {
    const estado = estadoFilaStock(fila);
    return fila.producto && (!busqueda || norm(`${fila.producto.code} ${fila.producto.name} ${fila.variant}`).includes(busqueda)) && (!filtro || estado.clave === filtro);
  }).sort((a, b) => `${a.producto.season} ${a.producto.name} ${a.variant}`.localeCompare(`${b.producto.season} ${b.producto.name} ${b.variant}`, "es"));
  tbody.innerHTML = filas.map(fila => {
    const estado = estadoFilaStock(fila);
    const ajuste = puedeAdministrar() ? `<button class="btn" data-ajustar-stock="${fila.product_id}" data-variante="${escaparHTML(fila.variant)}">Ajustar</button>` : "";
    return `<tr><td>${escaparHTML(fila.producto.season)}</td><td>${escaparHTML(fila.producto.code || "-")}</td><td>${escaparHTML(fila.producto.name)}</td><td>${escaparHTML(fila.variant === "TOTAL" ? "Stock general" : fila.variant)}</td><td class="numero">${fila.initial_quantity}</td><td class="numero"><strong>${fila.quantity}</strong></td><td class="${estado.clase}">${estado.texto}</td><td>${ajuste}</td></tr>`;
  }).join("") || '<tr><td colspan="8">No hay resultados.</td></tr>';
  const agotados = inventarioStock.filter(fila => estadoFilaStock(fila).clave === "agotado").length;
  const bajos = inventarioStock.filter(fila => estadoFilaStock(fila).clave === "bajo").length;
  document.getElementById("resumen-stock").textContent = `${inventarioProductos.size} productos · ${inventarioStock.length} posiciones · ${bajos} con stock bajo · ${agotados} agotadas`;
  document.getElementById("tabla-movimientos").innerHTML = inventarioMovimientos.map(movimiento => {
    const producto = inventarioProductos.get(movimiento.product_id);
    return `<tr><td>${new Date(movimiento.created_at).toLocaleString("es-AR")}</td><td>${escaparHTML(movimiento.order_number || "-")}</td><td>${escaparHTML(producto?.name || String(movimiento.product_id))}</td><td>${escaparHTML(movimiento.variant)}</td><td class="numero ${movimiento.quantity_delta < 0 ? "stock-agotado" : "stock-ok"}">${movimiento.quantity_delta > 0 ? "+" : ""}${movimiento.quantity_delta}</td><td>${escaparHTML(movimiento.reason)}</td></tr>`;
  }).join("") || '<tr><td colspan="6">Todavía no hay movimientos.</td></tr>';
  tbody.querySelectorAll("[data-ajustar-stock]").forEach(btn => btn.addEventListener("click", async () => {
    const fila = inventarioStock.find(item => item.product_id === btn.dataset.ajustarStock && item.variant === btn.dataset.variante);
    const nueva = prompt("Nueva cantidad disponible:", String(fila?.quantity ?? 0));
    if (nueva === null || !/^\d+$/.test(nueva.trim())) return;
    const motivo = prompt("Motivo del ajuste (obligatorio):", "Conteo manual");
    if (!motivo?.trim()) return;
    const { error } = await supabaseClient.rpc("adjust_inventory", { p_product_id: btn.dataset.ajustarStock, p_variant: btn.dataset.variante, p_new_quantity: Number(nueva), p_reason: motivo.trim() });
    if (error) return alert(`No se pudo ajustar el stock: ${error.message}`);
    await cargarInventario();
  }));
}

async function cargarPedidosDesdeBase(pedidosLocalesPendientes = []) {
  const { data, error } = await supabaseClient
    .from("orders")
    .select("payload")
    .order("updated_at", { ascending: false });
  if (error) throw error;
  const remotos = (data || []).map(fila => fila.payload).filter(Boolean);
  const idsRemotos = new Set(remotos.map(pedido => pedido.id));
  pedidosGuardados = [...remotos, ...pedidosLocalesPendientes.filter(pedido => !idsRemotos.has(pedido.id))];
  LS.set("bb_pedidos_guardados", pedidosGuardados);
  renderHistorialPedidos();
}

async function migrarPedidosLocales() {
  // Las escrituras directas quedan deshabilitadas. Los pedidos locales se
  // conservan como respaldo y sólo se publican al guardarlos mediante la RPC.
  return pedidosGuardados;
}

function nombreRol(role) {
  return ({ owner: "Propietaria", admin: "Administradora", operator: "Operadora", viewer: "Solo lectura" })[role] || role;
}

function mostrarAcceso(error = "") {
  document.body.classList.add("auth-pending");
  sesionPendienteNuevaClave = null;
  document.getElementById("auth-login-fields").hidden = false;
  document.getElementById("auth-setup-fields").hidden = true;
  document.getElementById("auth-email").required = true;
  document.getElementById("auth-password").required = true;
  document.getElementById("auth-new-password").required = false;
  document.getElementById("auth-confirm-password").required = false;
  document.getElementById("auth-submit").textContent = "Ingresar";
  document.getElementById("auth-error").textContent = error;
  document.getElementById("auth-password").value = "";
  document.getElementById("auth-email").focus();
}

function mostrarCreacionClave(session) {
  document.body.classList.add("auth-pending");
  sesionPendienteNuevaClave = session;
  document.getElementById("auth-login-fields").hidden = true;
  document.getElementById("auth-setup-fields").hidden = false;
  document.getElementById("auth-email").required = false;
  document.getElementById("auth-password").required = false;
  document.getElementById("auth-new-password").required = true;
  document.getElementById("auth-confirm-password").required = true;
  document.getElementById("auth-submit").textContent = "Activar mi cuenta";
  document.getElementById("auth-error").textContent = "";
  document.getElementById("auth-new-password").focus();
}

function aplicarPermisosInterfaz() {
  const editable = puedeEditarPedidos();
  const controlesPedido = [
    "btn-guardar-borrador", "btn-nuevo-pedido", "btn-agregar", "btn-vaciar"
  ];
  for (const id of controlesPedido) {
    const control = document.getElementById(id);
    if (control) control.hidden = !editable;
  }
  for (const id of ["btn-importar-excel", "btn-matching", "btn-reset"]) {
    const control = document.getElementById(id);
    if (control) control.hidden = !puedeAdministrar();
  }
  document.querySelectorAll(".layout input,.layout textarea,.layout select").forEach(control => {
    if (control.id === "buscador") return;
    control.disabled = !editable;
  });
  renderHistorialPedidos();
  renderStock();
}

async function autorizarSesion(session) {
  const { data: perfil, error } = await supabaseClient
    .from("app_users")
    .select("role,display_name,active")
    .eq("user_id", session.user.id)
    .maybeSingle();
  if (error || !perfil?.active) {
    await supabaseClient.auth.signOut();
    throw new Error("Esta cuenta no está habilitada para administrar pedidos.");
  }
  usuarioSesion = session.user;
  perfilAplicacion = perfil;
  document.getElementById("usuario-actual").textContent =
    `${perfil.display_name || session.user.email} · ${nombreRol(perfil.role)}`;
  document.body.classList.remove("auth-pending");
  document.getElementById("auth-error").textContent = "";
  aplicarPermisosInterfaz();
  recuperarPedidoEnCurso();
  await activarBaseCompartida();
}

async function iniciarAplicacionProtegida() {
  if (!supabaseClient) {
    mostrarAcceso("No se pudo cargar la conexión segura. Revisá internet y recargá la página.");
    return;
  }
  const { data, error } = await supabaseClient.auth.getSession();
  if (error) return mostrarAcceso("No se pudo verificar la sesión. Volvé a ingresar.");
  if (!data.session) {
    const mensaje = errorCallbackAuth === "otp_expired"
      ? "La invitación venció o ya fue utilizada. Pedí un enlace nuevo."
      : "";
    return mostrarAcceso(mensaje);
  }
  if (tipoCallbackAuth === "invite" || tipoCallbackAuth === "recovery") {
    mostrarCreacionClave(data.session);
    return;
  }
  try {
    await autorizarSesion(data.session);
  } catch (authorizationError) {
    mostrarAcceso(authorizationError.message);
  }
}

async function activarBaseCompartida() {
  document.getElementById("estado-base").textContent = "Sincronizando pedidos…";
  try {
    try {
      await sincronizarCatalogoAdministrado();
    } catch (errorCatalogo) {
      console.warn("Se conserva la copia local del catálogo.", errorCatalogo);
    }
    await cargarConfiguracionComercialCompartida();
    construirItems();
    pedidoItems = pedidoItems.map(normalizarItemPedido);
    renderTablaPedido();
    actualizarBarraEstado();
    if (document.activeElement === elBuscador || elBuscador.value.trim()) actualizarResultadosBuscador();
    await cargarInventario();
    const pedidosLocalesPendientes = await migrarPedidosLocales();
    await cargarPedidosDesdeBase(pedidosLocalesPendientes);
    baseCompartidaLista = true;
    document.getElementById("estado-base").textContent = "Base compartida conectada";
    document.getElementById("estado-base").classList.remove("error");
  } catch (error) {
    console.error(error);
    document.getElementById("estado-base").classList.add("error");
    document.getElementById("estado-base").textContent = "Error de conexión";
    alert("No se pudo sincronizar la base compartida. Revisá la conexión y recargá la página.");
  }
}

async function iniciarBaseCompartida() {
  if (!supabaseClient) {
    document.getElementById("estado-base").textContent = "Error de conexión";
    alert("No se pudo cargar Supabase. Revisá tu conexión a internet.");
    return;
  }
  await activarBaseCompartida();
}

/* ==========================================================================
   INICIO
   ========================================================================== */
["f-numero", "f-fecha", "f-cliente", "f-telefono", "f-transporte", "f-observaciones", "f-estado", "in-descuento", "in-envio"].forEach(id => {
  document.getElementById(id).addEventListener("input", marcarPedidoConCambios);
});
document.getElementById("f-estado").addEventListener("change", () => {
  actualizarEstiloEstado();
  marcarPedidoConCambios();
});
document.getElementById("btn-guardar-borrador").addEventListener("click", guardarPedidoActual);
document.getElementById("btn-nuevo-pedido").addEventListener("click", nuevoPedido);
document.getElementById("btn-historial").addEventListener("click", async () => {
  try {
    await cargarPedidosDesdeBase();
  } catch (error) {
    console.error(error);
    alert("No se pudo actualizar la lista desde la base compartida.");
  }
  abrirModal("modal-historial");
});
document.getElementById("buscar-pedidos").addEventListener("input", renderHistorialPedidos);
document.getElementById("filtrar-estado").addEventListener("change", renderHistorialPedidos);
document.getElementById("btn-stock").addEventListener("click", async () => {
  try { await cargarInventario(); } catch (error) { console.error(error); alert("No se pudo actualizar el stock."); }
  abrirModal("modal-stock");
});
document.getElementById("auth-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!supabaseClient) return mostrarAcceso("No se pudo cargar la conexión segura.");
  const button = document.getElementById("auth-submit");
  const modoCreacionClave = Boolean(sesionPendienteNuevaClave);
  button.disabled = true;
  document.getElementById("auth-error").textContent = "Ingresando…";
  try {
    if (sesionPendienteNuevaClave) {
      const password = document.getElementById("auth-new-password").value;
      const confirmation = document.getElementById("auth-confirm-password").value;
      if (password.length < 8) throw new Error("La contraseña debe tener al menos 8 caracteres.");
      if (password !== confirmation) throw new Error("Las contraseñas no coinciden.");
      document.getElementById("auth-error").textContent = "Activando cuenta…";
      const { error } = await supabaseClient.auth.updateUser({ password });
      if (error) throw new Error("No se pudo guardar la contraseña. Abrí nuevamente la invitación.");
      history.replaceState(null, "", `${location.pathname}${location.search}`);
      const session = sesionPendienteNuevaClave;
      await autorizarSesion(session);
      sesionPendienteNuevaClave = null;
      return;
    }
    const { data, error } = await supabaseClient.auth.signInWithPassword({
      email: document.getElementById("auth-email").value.trim(),
      password: document.getElementById("auth-password").value
    });
    if (error) throw new Error("Correo o contraseña incorrectos.");
    await autorizarSesion(data.session);
  } catch (error) {
    if (modoCreacionClave) {
      document.getElementById("auth-error").textContent = error.message || "No se pudo activar la cuenta.";
    } else {
      mostrarAcceso(error.message || "No se pudo ingresar.");
    }
  } finally {
    button.disabled = false;
  }
});
document.getElementById("auth-reset-password").addEventListener("click", async () => {
  if (!supabaseClient) return mostrarAcceso("No se pudo cargar la conexión segura.");
  const email = document.getElementById("auth-email").value.trim();
  if (!email || !document.getElementById("auth-email").checkValidity()) {
    document.getElementById("auth-error").textContent = "Escribí primero tu correo.";
    document.getElementById("auth-email").focus();
    return;
  }
  const button = document.getElementById("auth-reset-password");
  button.disabled = true;
  document.getElementById("auth-error").textContent = "Enviando enlace…";
  const redirectTo = `${location.origin}${location.pathname}`;
  const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo });
  document.getElementById("auth-error").textContent = error
    ? "No se pudo enviar el enlace. Intentá nuevamente en unos minutos."
    : "Revisá tu correo. El enlace para crear una contraseña dura 60 minutos.";
  button.disabled = false;
});
document.getElementById("btn-cerrar-sesion").addEventListener("click", async () => {
  if (pedidoConCambios && !confirm("Hay cambios sin guardar. ¿Cerrar sesión igualmente?")) return;
  await supabaseClient.auth.signOut();
  location.reload();
});
document.getElementById("buscar-stock").addEventListener("input", renderStock);
document.getElementById("filtrar-stock").addEventListener("change", renderStock);
window.addEventListener("beforeunload", event => {
  if (!pedidoConCambios) return;
  event.preventDefault();
  event.returnValue = "";
});
window.addEventListener("online", actualizarCatalogoPedidos);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) actualizarCatalogoPedidos();
});
setInterval(actualizarCatalogoPedidos, 10000);

function recuperarPedidoEnCurso() {
  const borrador = LS.get(CLAVE_BORRADOR_ACTUAL, null);
  if (!borrador || !Array.isArray(borrador.items)) return;
  if (!confirm("Encontramos un pedido sin guardar. ¿Querés recuperarlo?")) {
    localStorage.removeItem(CLAVE_BORRADOR_ACTUAL);
    return;
  }
  cargandoPedido = true;
  pedidoActualId = borrador.id || null;
  document.getElementById("f-numero").value = borrador.numero || "";
  document.getElementById("f-fecha").value = borrador.fecha || new Date().toLocaleDateString("es-AR");
  document.getElementById("f-cliente").value = borrador.cliente || "";
  document.getElementById("f-telefono").value = borrador.telefono || "";
  document.getElementById("f-transporte").value = borrador.transporte || "";
  document.getElementById("f-observaciones").value = borrador.observaciones || "";
  document.getElementById("f-estado").value = borrador.estado || "Borrador";
  document.getElementById("in-descuento").value = borrador.descuento || 0;
  document.getElementById("in-envio").value = borrador.envio || 0;
  pedidoItems = borrador.items.map(item => normalizarItemPedido({ ...item, imagenes: [...(item.imagenes || [])] }));
  cargandoPedido = false;
  pedidoConCambios = true;
  document.getElementById("indicador-cambios").classList.remove("oculto");
  actualizarEstiloEstado();
  renderTablaPedido();
}

construirItems();
renderTablaPedido();
actualizarBarraEstado();
actualizarEstiloEstado();
iniciarAplicacionProtegida();
