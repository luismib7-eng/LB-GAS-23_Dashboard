# Fase 2 · Emisión automática del CFDI 4.0 (documentada, NO implementada)

## Lo que ya existe (fase 1)

- `profiles` guarda por cliente: `rfc`, `razon_social`, `regimen_fiscal` (c_RegimenFiscal),
  `cp_fiscal`, `uso_cfdi` (c_UsoCFDI) y `requiere_factura`.
- «No requiero factura» guarda el RFC genérico de público en general, régimen 616, uso S01 y
  como código postal el `CP_EMISOR` (CFDI 4.0 pide que coincida con el lugar de expedición).
- Validación por **forma** (`web/js/sat.js`): RFC de 12/13 caracteres con fecha posible, CP de
  5 dígitos, claves de los catálogos. **No** se valida contra el SAT.
- Stripe emite su recibo/factura propia (no es CFDI). El cliente de Stripe lleva el RFC y la
  razón social en `metadata`.
- Hoy el CFDI se emite a mano con esos datos.

## Diseño propuesto para la fase 2

1. **PAC**: Facturapi (u otro). Cuenta, certificado de sello digital (CSD) del emisor y su
   llave cargados en el PAC, nunca en este repositorio. Llave del PAC como Secret en Pages
   (`FACTURAPI_KEY`).
2. **Disparador**: el webhook `invoice.paid` (mensual) y `checkout.session.completed` con
   `payment_status=paid` o `checkout.session.async_payment_succeeded` (anual). Un módulo nuevo
   `lib/cfdi.js` llamado desde `lib/webhook.js` después de actualizar el acceso.
3. **Idempotencia**: tabla `cfdis (stripe_invoice_id unique, stripe_checkout_session_id unique,
   uuid_sat, estado, error, xml_url, pdf_url, creado)`. Un evento repetido no timbra dos veces.
   La llave de idempotencia del PAC = id del objeto de Stripe.
4. **Conceptos**: clave de producto/servicio del SAT para servicios de software (confirmar con
   el contador), unidad E48 (unidad de servicio), objeto de impuesto 02, IVA trasladado 16%
   (u 8% en zona fronteriza si se decide así), forma de pago 04 (tarjeta de crédito), 28
   (débito) o 03 (transferencia) según el `payment_method` de Stripe; método PUE.
5. **Errores de timbrado** (nombre o CP que no coinciden con la constancia, régimen
   incompatible con el uso): el acceso NO se condiciona al CFDI. Se guarda el error, se avisa
   al cliente en «Mi cuenta» para corregir datos y se reintenta desde un endpoint de
   administración.
6. **Entrega**: el PAC envía XML y PDF por correo; «Mi cuenta» lista los CFDI con enlaces.
7. **Cancelaciones y notas de crédito**: reembolsos de anualidad → CFDI de egreso; se deja para
   después de que el flujo de ingreso esté estable.
8. **Pruebas**: modo sandbox del PAC + modo de prueba de Stripe; las mismas pruebas de webhook
   de `tests/webhook.test.mjs` extendidas con un PAC simulado.

## Por qué no ahora

La emisión automática toca el régimen fiscal del emisor, que aún está por definir (persona
física o moral titular de la cuenta de Stripe), y un CFDI mal timbrado tiene costo fiscal.
Primero se valida el cobro; luego se automatiza la factura.
