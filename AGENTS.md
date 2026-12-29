# Reglas Permanentes — Bajío Sneakers v1.0

Fuente única de verdad de negocio, seguridad y operación para el repositorio `ricardooh51/bajio-sneakers-tienda`.

## Alcance y protecciones
- **Workspace:** `C:\Users\ricar\.gemini\antigravity\scratch\bajio-sneakers-tienda`
- **Respaldo intocable:** `backup_v1/` — **PROHIBIDO** modificar, borrar o subir a git.
- **Credenciales locales:** `.clasp.json`, `.clasprc.json` y cualquier archivo de credenciales/tokens deben permanecer siempre excluidos en `.gitignore`.

## 1. Precios y mayoreo
- Leer precios base **SIEMPRE** desde la hoja `Inventario` en `Code.gs`.
- Ignorar cualquier `subtotal`, `descuento` o `total` enviado por el navegador (`index.html`).
- Descuento de mayoreo: **5% en pedidos de 6 o más pares** (eliminar cualquier referencia previa a 15%).
- Pedidos de **+20 pares:** mantener aviso/confirmación de negociación con asesor.

## 2. Modalidades de entrega (`tipo_entrega`)
- `RECOLECCION` (San Lorenzo Chimalhuacán, 56340): sin CP obligatorio del cliente (`56340` interno o `NULL`), costo **$0 MXN**.
- `PUNTO_METRO` (estación del Metro CDMX): sin CP obligatorio del cliente (`NULL`; registrar `estacion_metro`), costo **$0 MXN fijo**.
- `ENVIO_PAQUETERIA`: **CP obligatorio de exactamente 5 dígitos (`CHAR(5)`)**, costo según tarifa/cotización.

## 3. Validaciones en `index.html` (sin romper UI existente)
- Nombre completo: obligatorio, mínimo 2 palabras, no vacío.
- Teléfono WhatsApp: limpiar espacios/guiones/`+52` y validar exactamente **10 dígitos numéricos**.
- CP: validar 5 dígitos **SOLO** cuando `tipo_entrega === 'ENVIO_PAQUETERIA'`.
- Preservar intactos:
  - Galería de 3 fotos (`Court Blanco Marino`).
  - Insignias `NUEVO -> OFERTA -> NAC/IMP`.
  - Selector de cantidad sin tope de 10.

## 4. Seguridad en `Code.gs`
- Sanitización contra inyección de fórmulas en Google Sheets: si un texto inicia con `=`, `+`, `-`, `@`, `\t` o `\r`, anteponer `'`.
- Revalidar en servidor: nombre (mínimo 2 palabras, no vacío), teléfono (exactamente 10 dígitos tras limpiar) y CP (exactamente 5 dígitos **solo** en `ENVIO_PAQUETERIA`).

## 5. Cola FIFO + TTL de 60 minutos + 10 minutos de gracia
- Al apartar (`PENDIENTE`): `expira_en = creado_en + 60 min`.
- Tiempo de gracia para el operador: **+10 minutos** (`corte_liberacion = expira_en + 10 min`, total 70 min).
- `liberarReservasVencidas()` solo marca `VENCIDO` y libera `stock_reservado` cuando `now >= corte_liberacion` y el pedido sigue en `PENDIENTE`.

## 6. Concurrencia (`LockService`) e idempotencia
- Envolver operaciones críticas (`crearApartado`, `confirmarPedido`, `cancelarPedido`, `liberarReservasVencidas`) en `LockService.getScriptLock()` con `tryLock(10000)` y liberación obligatoria en `finally { lock.releaseLock(); }`.
- Si no se obtiene el candado, responder error limpio (*"Sistema ocupado, reintenta en unos segundos"*) sin escrituras parciales.
- Validar `idempotency_key` antes de escribir para impedir pedidos duplicados o doble liberación.
- Recalcular dentro del candado:
  `disponible_real = stock_fisico - suma(PENDIENTE no vencidos) - suma(CONFIRMADO)`
  Si `disponible_real < cantidad`, rechazar limpio.

## 7. Transiciones válidas de `Pedidos` (Máquina de estados)
- `(nuevo) -> PENDIENTE`
- `PENDIENTE -> CONFIRMADO` (solo si no venció)
- `PENDIENTE -> VENCIDO` (solo si `now >= corte_liberacion`)
- `PENDIENTE -> CANCELADO`
- `CONFIRMADO -> ENTREGADO`
- Prohibido confirmar un pedido ya `VENCIDO` o `CANCELADO`.

## 8. Conciliación real (cero descuentos fantasma)
- **PROHIBIDO** forzar `stock_reservado = 0` de forma global en `Inventario`.
- Al cerrar pruebas E2E, borrar **SOLO** filas marcadas como `PRUEBA_V1` y ejecutar `reconciliarStockReservado()` sumando únicamente pedidos `PENDIENTE` activos.

## 9. Política de permisos y autonomía

### Permisos automáticos (NO pedir confirmación; ejecutar directo)
- Lectura e inspección de archivos del workspace (`index.html`, `Código.js`, `AGENTS.md`, `.gitignore`, `.claspignore`, `appsscript.json`).
- Comandos de solo lectura y diagnóstico: `git status`, `git diff`, `git log`, `dir`, `ls`, `clasp status`, `clasp deployments`.
- Verificaciones de sintaxis y pruebas locales que no modifiquen producción ni borren archivos.

### Permisos con confirmación manual obligatoria (DETENERSE y preguntar antes)
- Publicar en producción: `git push`, `clasp push`, `clasp deploy` o cambios de versión en Apps Script.
- Eliminar o sobrescribir archivos del repo o filas en Google Sheets (`Inventario` / `Pedidos`), excepto registros marcados explícitamente como `PRUEBA_V1` dentro de una corrida E2E ya autorizada.
- Instalar paquetes (`npm install`, `winget`), modificar `.clasp.json`, credenciales o tokens.
- Cualquier acción que toque `backup_v1/`.
