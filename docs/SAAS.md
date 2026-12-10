# LB GAS 23 · Monitor de Precios — suscripción en autoservicio

Guía de configuración, pruebas y paso a producción. Escrita el 9 de diciembre de 2026 junto
con el código que describe. Todo lo que aquí se afirma está en este repositorio; donde algo
depende de una cuenta externa, se dice.

---

## 1. Qué cambió y qué no

### Lo que NO cambió

- **El ETL.** `xml_a_csv.py`, `historico_a_xlsx.py`, `auditoria.py` y el corte diario de las
  13:00 UTC siguen igual. `historico.csv` y `movimientos.csv` se siguen acumulando y
  guardando en git **antes** de cualquier paso nuevo (regla 1.2).
- **El tablero.** `index.html` de la raíz no se tocó. Sigue abriendo como archivo estático.
  La versión con sesión se **construye** a partir de él (ver 2.3), así que hay una sola
  fuente del tablero.
- **`clientes/` y `preparar_cliente.py`.** Siguen generándose cada día hasta que hagas el
  corte (sección 7). ENERSO no se queda sin servicio en ningún momento.

### Lo que se agregó

| Pieza | Dónde | Qué hace |
|---|---|---|
| Sitio público | `web/` → `dist/` | Landing (la del 5 de diciembre, ampliada), «Mi cuenta», plantillas legales |
| Tablero con sesión | `dist/app/` | El mismo `index.html`, con arranque que pide sesión y plan |
| API | `functions/api/` + `lib/` | Cuenta, perfil y CFDI, prueba gratis, Checkout, Portal, webhooks, datos |
| Base de datos | `supabase/migrations/` | `profiles`, `subscriptions`, `miembros`, `stripe_events`, con RLS |
| Datos privados | `scripts/publicar_r2.py` | Sube el corte a R2, recortado por entidad |
| Stripe | `scripts/stripe_configurar.mjs` | Crea producto, precios, IVA, portal y webhook |
| Clientes actuales | `scripts/alta_cortesia.mjs` | Acceso manual sin Stripe |
| Publicaciones en X y alertas por correo | `scripts/publicar_x.py`, `scripts/alertas_suscriptores.py` | Ver `docs/X-Y-ALERTAS.md` |
| Pruebas | `tests/`, `.github/workflows/pruebas.yml`, `.devcontainer/` | 52 pruebas en Actions + demostración en Codespaces |

### Premisas del encargo que se corrigieron (diagnóstico del 9 dic)

- **No había Google Sheets.** Los datos salen del XML de la CNE y viven en CSV dentro del
  repositorio. No se necesita cuenta de servicio de Google.
- **Vercel Hobby no permite uso comercial.** Se usa Cloudflare Pages + Functions + R2.
- **OXXO no sirve para la anualidad.** Su tope por pago es de $10,000 MXN y la anualidad más
  baja con IVA es de $16,704. La anualidad se paga con **tarjeta o transferencia SPEI** de
  Stripe. OXXO tampoco admite reembolsos.
- **No hay tabla `price_data`.** Los CSV siguen siendo la única fuente; R2 los guarda en
  privado y la API los entrega recortados. Así no se reescribió el parseo del tablero,
  que es el componente con más errores corregidos del proyecto.

---

## 2. Arquitectura

```
CNE (XML) ──► GitHub Actions (repo PRIVADO)
               ├─ xml_a_csv.py ─► CSV en git  (historico/movimientos: memoria larga)
               └─ publicar_r2.py ─► R2 privado: v1/cortes/<fecha>/{encabezados,estados/<entidad>,completos}
                                     └─ v1/actual.json (se escribe AL FINAL)

Navegador ──► Cloudflare Pages
               ├─ /            landing (estática)
               ├─ /cuenta/     entrar · perfil y CFDI · plan · usuarios
               ├─ /app/        tablero (index.html + arranque con sesión)
               └─ /api/*       Functions ──► Supabase (Auth + Postgres con RLS)
                                         ──► Stripe (Checkout, Portal)
                                         ──► R2 (binding DATOS)
Stripe ──webhook firmado──► /api/webhooks/stripe ──► subscriptions
```

### 2.1 Quién decide el acceso

Una sola función, `lib/acceso.js → resolverAcceso()`. La usan `/api/me`, `/api/config`,
`/api/datos` y `/api/miembros`.

- **stripe** (mensual): acceso con `active`, `trialing` o `past_due` (mientras Stripe
  reintenta el cobro), con 3 días de gracia sobre el fin de periodo por si el webhook tarda.
- **anual / cortesía / prueba**: acceso con `estado = activa` dentro de `inicio`–`fin`.
- **Miembros**: heredan el acceso y el alcance del titular.
- Con varias filas vigentes gana la de alcance nacional, luego la de más estaciones.

### 2.2 Alcance de datos

- Autoservicio: las entidades que el cliente elige en su perfil (hasta
  `MAX_ESTADOS_AUTOSERVICIO`, 2 por omisión). Con plan vigente puede cambiarlas cada
  `DIAS_ENTRE_CAMBIOS_DE_ESTADO` días (30): evita rotar de estado en estado con un solo plan.
- Cortesía: las entidades que fija el alta, o alcance nacional.
- El recorte es **físico**: lo que no corresponde al suscriptor nunca sale del bucket.
  `tests/datos.test.mjs` comprueba que el recorte de las 6 entidades de ENERSO sale
  **idéntico, fila por fila**, al que hoy genera `preparar_cliente.py` en `clientes/enerso/`.
- `historico.xlsx` y `reporte_mercado.csv` (agregados sin identidad de estación) se
  sirven completos, igual que `preparar_cliente.py` los copiaba a cada instancia.
- `MIS_MAX` (estaciones propias en «Mis estaciones») = estaciones contratadas.

### 2.3 Cómo se construye el tablero con sesión

`node scripts/construir_web.mjs`:

1. Copia `web/` a `dist/`.
2. Copia el `index.html` de la raíz a `dist/app/index.html` con cuatro cambios:
   inserta `supabase.js`, `sesion.js` y `arranque.js` justo después de `<script id="config">`;
   convierte `<script id="app">` en `type="text/plain"` (lo ejecuta el arranque cuando ya
   tiene la configuración del usuario); agrega `https://*.supabase.co` al `connect-src` de la
   CSP en `<meta>` (sin esto la sesión se cae a la hora); y cambia la frase «no recaba datos
   personales» del aviso de almacenamiento, que con cuentas dejaría de ser cierta.
3. Copia `sw.js`, `manifest.json` e iconos.
4. **Se niega a terminar** si en `dist/` hay un `.csv`, `.xlsx`, `.xml` o `.json` que no sea
   `sitemap.xml`, `_routes.json` o `app/manifest.json`.

`sw.js` sube a **v13**: deja pasar `/api/*` directo a la red y no lo guarda en caché.

### 2.4 Seguridad

- Ninguna llave secreta en el navegador. El navegador solo ve `SUPABASE_URL` y la llave
  pública (diseñada para serlo).
- RLS: el navegador **solo lee** su perfil y sus suscripciones. No hay políticas de escritura
  y se revocaron los privilegios de INSERT/UPDATE/DELETE. Probado en PostgreSQL 16: un usuario
  no puede darse acceso ni editar `prueba_usada`.
- Webhooks: firma verificada contra el cuerpo crudo, ventana de 5 minutos, comparación en
  tiempo constante. Idempotencia por `stripe_events.id`. El estado de una suscripción se lee
  de la API de Stripe al procesar, no del evento: el orden de llegada no importa.
- Pagos anuales: se otorgan una sola vez por sesión de Checkout (columna única).
- El monto nunca viaja desde el navegador: sale del Price de Stripe.
- POST solo desde el propio origen; token en encabezado, no en cookie. La cookie `lbg_at`
  solo existe para la ruta `/api/datos` (el botón «Histórico» descarga con un enlace).
- Al salir, o si entra otro usuario en el mismo navegador, se borra la copia local de datos.

---

## 3. Cuentas y claves que hay que crear

| Servicio | Para qué | Costo de entrada |
|---|---|---|
| Dominio `lbgas.mx` | `monitor.lbgas.mx`, correo de acceso, Stripe | registro anual del dominio |
| Cloudflare | Pages, Functions, R2, DNS | gratis; **recomendado** Workers Paid (US$5/mes) por el límite de 10 ms de CPU del plan gratuito |
| Supabase | Auth y base de datos | plan gratuito para empezar |
| Proveedor SMTP (Resend, Brevo…) | enlaces de acceso | plan gratuito para empezar |
| Stripe México | cobro | comisión por transacción |
| GitHub | repo privado + Actions | el plan gratuito incluye minutos para repos privados |

Google Cloud **no** hace falta, salvo que quieras «Entrar con Google».

---

## 4. Configuración paso a paso

> Haz todo primero en **modo de prueba** de Stripe y en un despliegue de vista previa.

### Paso 0 · Dominio

1. Registra `lbgas.mx` y pon sus DNS en Cloudflare (Add a site).
2. El subdominio `monitor` lo creará Pages en el paso 4.

### Paso 1 · Supabase

1. Crea el proyecto (región más cercana disponible a México).
2. **SQL Editor** → pega y ejecuta `supabase/migrations/20261209000000_saas_base.sql`.
   Se puede volver a correr sin duplicar nada.
3. **Authentication → URL Configuration**
   - Site URL: `https://monitor.lbgas.mx`
   - Redirect URLs: `https://monitor.lbgas.mx/cuenta/**`, `https://monitor.lbgas.mx/app/**`
     y, para vistas previas, `https://*.TU-PROYECTO.pages.dev/**`
4. **Authentication → Providers → Email**: habilitado, con enlace mágico. Contraseñas: no
   hacen falta.
5. **Authentication → SMTP Settings**: configura tu proveedor con remitente del dominio
   (ej. `acceso@lbgas.mx`) y sus registros SPF/DKIM. **Sin SMTP propio, Supabase solo envía
   correos a los miembros de tu equipo**: nadie más podría entrar.
6. **Authentication → Rate Limits**: con SMTP propio el tope inicial es de 30 correos por hora.
   Súbelo si haces una campaña.
7. **Email Templates**: traduce «Magic Link» e «Invite user» al español.
8. (Opcional) Google: Providers → Google, con un cliente OAuth de Google Cloud; luego
   `GOOGLE_HABILITADO=si`.
9. **Project Settings → API**: copia `URL`, la llave pública (anon/publishable) y la
   service role (secret).

### Paso 2 · R2

1. Cloudflare → R2 → **Create bucket** `lbgas23-datos`. **Sin acceso público**: no actives
   «Public access» ni dominio para el bucket.
2. R2 → **Manage API tokens** → token con *Object Read & Write* limitado a ese bucket. Copia
   Access Key ID, Secret Access Key y el Account ID.

### Paso 3 · GitHub

1. Repo → Settings → Secrets and variables → **Actions** → Secrets:
   `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (= `lbgas23-datos`).
2. Actions → «Actualizar precios de combustibles» → **Run workflow**. El paso nuevo
   «Publicar el corte en el almacenamiento privado (R2)» debe terminar en verde y en el
   bucket debe aparecer `v1/actual.json`.

> Puedes revisar el recorte antes de subirlo:
> `python3 scripts/publicar_r2.py --origen . --salida /tmp/r2 --sin-subir`

### Paso 4 · Cloudflare Pages

1. Workers & Pages → Create → Pages → **Connect to Git** → este repositorio.
2. Build settings: Framework *None* · Build command `node scripts/construir_web.mjs` ·
   Output directory `dist` · Root `/`.
3. Settings → **Bindings** → R2 bucket: nombre `DATOS`, bucket `lbgas23-datos`. En
   *Production* y en *Preview*.
4. Settings → **Variables and Secrets**: todo lo de `.env.example`. Lo marcado [SECRETO] como
   *Secret*. En *Preview*, llaves `sk_test_`; en *Production*, también `sk_test_` hasta que
   termines la lista de la sección 8.
5. Custom domains → `monitor.lbgas.mx`.
6. Abre `https://monitor.lbgas.mx/api/salud`: debe decir `"ok": true`, `faltan: []` y
   `datos: "corte AAAA-MM-DD"`.

### Paso 5 · Stripe (modo de prueba)

1. Crea la cuenta de Stripe México. Giro: **software / SaaS**, no estación de servicio.
2. Settings → **Payment methods**: tarjetas y **Transferencias bancarias de México (SPEI)**.
3. En tu computadora (Node 18+), desde la raíz del repo:
   ```bash
   STRIPE_SECRET_KEY=sk_test_... SITIO_URL=https://monitor.lbgas.mx \
     node scripts/stripe_configurar.mjs --webhook
   ```
   Crea producto, precio mensual escalonado, 6 precios anuales, IVA 16%, portal y webhook.
   Imprime las variables `STRIPE_PRICE_*`, `STRIPE_TAX_RATE_IVA`, `STRIPE_PORTAL_CONFIG` y
   `STRIPE_WEBHOOK_SECRET`. Cópialas a Pages y vuelve a desplegar.
4. Si prefieres el webhook a mano: Developers → Webhooks → endpoint
   `https://monitor.lbgas.mx/api/webhooks/stripe` con estos eventos:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `checkout.session.async_payment_failed`, `checkout.session.expired`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.payment_failed`, `invoice.paid`.
5. Settings → Branding: logotipo y colores (`#1E3A5F`, `#D8A64A`).

---

## 5. Probar en modo de prueba

### 5.1 Pruebas automáticas (sin cuentas ni red)

```bash
node --test tests/*.test.mjs
```

52 pruebas: lista de precios (y que la tabla de la landing coincida), entidades contra el
catálogo real, firma de webhooks, reglas de acceso, recorte idéntico al de ENERSO, flujo
completo de webhooks (duplicados, orden inverso, SPEI pendiente y confirmado, reintento tras
fallo), checkout, portal, perfil y CFDI, prueba gratis, usuarios y que ninguna respuesta
exponga secretos; además, que la construcción no publique datos ni llaves y que el
`index.html` de la raíz siga intacto.

Prueba de navegador (opcional, requiere Playwright): instrucciones al inicio de
`tests/e2e/navegador.py`. Levanta el sitio construido con datos reales recortados y verifica
que el tablero carga solo las 6 entidades de ENERSO a través de la API.

### 5.1 bis · En GitHub, sin crear ninguna cuenta

**GitHub Pages no sirve para probar esto**: solo publica archivos estáticos y la cuenta, el
cobro y los datos necesitan la API. En GitHub hay dos formas que sí funcionan:

**a) Pruebas automáticas en Actions.** `.github/workflows/pruebas.yml` corre las pruebas, la
construcción del sitio, el recorte por entidad y la auditoría en cada push con código y en
cada Pull Request. El resultado aparece como palomita verde o tache rojo junto al commit y
en la pestaña *Actions*. No corre con los commits del corte diario (solo traen datos).

**b) Demostración navegable en Codespaces.** Repositorio → botón verde **Code** → pestaña
**Codespaces** → elige la rama → **Create codespace**. Al terminar de arrancar (2–4 minutos
la primera vez) se abre el puerto 8799; si no, pestaña *Puertos* → 8799 → icono de globo.
Entra a **`/demo/`**:

| Botón | Qué pruebas |
|---|---|
| Cliente con cortesía (ENERSO) → tablero | El tablero con sesión, con solo sus 6 entidades |
| Usuario nuevo | Perfil y CFDI, prueba gratis, compra mensual o anual desde cero |
| Usuario sin plan | La pantalla que ve quien no tiene plan |
| Confirmar transferencia | Llega el SPEI de una anualidad pendiente |

En la demo, Supabase y Stripe están **simulados en memoria**: el pago abre una página local
«Pago simulado» y el portal una página «Portal de pagos simulado» (cambiar estaciones,
cancelar, simular un cobro rechazado). Las funciones de la API y los datos sí son los reales.
El enlace mágico por correo no llega (no hay correo); por eso se entra desde `/demo/`. Todo
se borra al apagar el codespace. Las horas de Codespaces del plan gratuito de GitHub alcanzan
de sobra para esto; apágalo al terminar (*Code → Codespaces → Stop*).

En tu computadora lo mismo: `bash .devcontainer/arrancar-demo.sh` y abre
`http://127.0.0.1:8799/demo/`.

**La prueba con Stripe y Supabase de verdad** (cobro en modo de prueba, correo de acceso,
webhook real) necesita las cuentas de la sección 4: Cloudflare Pages se conecta a este
repositorio y publica una vista previa por cada rama, así que también se maneja desde GitHub.

### 5.2 Tarjetas de prueba

| Tarjeta | Resultado |
|---|---|
| `4242 4242 4242 4242` | pago aprobado |
| `4000 0025 0000 3155` | pide autenticación 3D Secure |
| `4000 0000 0000 9995` | rechazada por fondos insuficientes |
| `4000 0000 0000 0341` | se guarda, pero el cobro siguiente falla (prueba de renovación fallida) |

Cualquier fecha futura y cualquier CVC.

### 5.3 Transferencia SPEI de prueba

1. Contrata un plan anual y elige transferencia. La cuenta queda «Pago anual pendiente».
2. Stripe Dashboard (modo prueba) → el cliente → saldo en efectivo → simular transferencia
   por el monto de la factura. O con la API:
   `POST /v1/test_helpers/customers/{cus_...}/fund_cash_balance` con `amount`, `currency=mxn`.
3. Llega `checkout.session.async_payment_succeeded` y la cuenta pasa a «Vigente» por 12 meses.

### 5.4 Stripe CLI (webhooks en local)

```bash
stripe login
stripe listen --forward-to http://localhost:8788/api/webhooks/stripe   # imprime un whsec_ para .dev.vars
npm run dev                                                           # otra terminal
```

`npm run dev` construye `dist/` y levanta `wrangler pages dev` con un R2 local vacío. Para
probar datos en local, lo práctico es usar un despliegue de **vista previa** de Pages (cada
rama genera uno) conectado al bucket real con llaves de prueba.

`stripe trigger checkout.session.completed` sirve para ver que la firma pasa, pero esos
eventos no traen `user_id`: el webhook los registra y los omite (`sin_usuario`). Para un
flujo completo, contrata desde `/cuenta/`.

### 5.5 Renovaciones y vencimientos

Billing → **Test clocks**: crea un reloj, un cliente y una suscripción en él, y adelanta el
tiempo un mes para ver `invoice.paid` o, con la tarjeta `…0341`, `invoice.payment_failed` →
`past_due` → `unpaid`/`canceled`, y cómo el acceso se corta solo.

### 5.6 Recorrido manual sugerido

1. `/` → «Crear cuenta y probar gratis» → correo → enlace → perfil (entidad + datos
   fiscales o «No requiero factura») → «Activar prueba gratis» → «Abrir el tablero».
2. Plan mensual de 3 estaciones con `4242…` → vuelve a la cuenta, «Listo: tu plan está activo».
3. «Administrar suscripción» → cambia a 5 estaciones → el tablero muestra «de 5 seleccionadas».
4. Cancela en el portal → «Termina el …» en la cuenta; al vencer, el tablero pide plan.
5. Invita a un usuario → entra con su correo → ve el mismo alcance.

---

## 6. Clientes actuales: acceso de cortesía

```bash
# Con SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en el entorno o en .dev.vars
node scripts/alta_cortesia.mjs --correo CORREO_DEL_TITULAR \
  --etiqueta "ENERSO · Licencia Comercializadora" \
  --estados "Jalisco,Guanajuato,Michoacán,Aguascalientes,Colima,Zacatecas" \
  --estaciones 10 --radio 5 --usuarios 5 \
  --miembros "CORREO_2,CORREO_3" \
  --hasta AAAA-MM-DD

node scripts/alta_cortesia.mjs --listar
node scripts/alta_cortesia.mjs --correo CORREO --baja
```

Esos valores replican la instancia actual de ENERSO (los del paso «Regenerar las instancias»
del workflow). El usuario se crea confirmado y sin correo; entra en `/cuenta/` con su correo y
recibe el enlace. `--nacional` en lugar de `--estados` da alcance nacional.

Por SQL, si lo prefieres (SQL Editor):

```sql
insert into public.subscriptions (user_id, origen, estado, estaciones, estados, radio_km, etiqueta)
select id, 'cortesia', 'activa', 10,
       array['Jalisco','Guanajuato','Michoacán','Aguascalientes','Colima','Zacatecas'], 5, 'ENERSO'
from auth.users where lower(email) = lower('CORREO_DEL_TITULAR');
```

**Subcuentas de ENERSO.** Hoy el padrón `clientes/enerso/subcuentas.csv` solo trae tres
filas de ejemplo. En el modelo nuevo, cada subcuenta real es una cortesía con su propia
entidad. El recorte por **radio** de las subcuentas (`radio_datos_km`) no se replicó: el
recorte es por entidad. Si una subcuenta real necesita el corte por radio, es trabajo aparte.

---

## 7. Corte: de GitHub Pages al sitio con suscripción

En este orden, sin saltarse pasos:

1. Pasos 0 a 5 completos y `/api/salud` en verde.
2. Altas de cortesía de ENERSO (sección 6) y prueba de que sus usuarios entran y ven sus 6
   entidades.
3. Avisar a ENERSO la nueva dirección `https://monitor.lbgas.mx/app/`.
4. Variable de repositorio (Settings → Variables → Actions)
   `PUBLICAR_INSTANCIAS_ESTATICAS = no`. El workflow deja de regenerar `clientes/`.
5. **Hacer privado el repositorio** (Settings → General → Danger Zone). En el plan gratuito
   de GitHub esto apaga GitHub Pages: la URL vieja deja de servir datos. El workflow sigue
   corriendo.
6. Con el repo ya privado: `git rm -r clientes/` y commit.

**Lo que no se puede deshacer:** todo lo que se publicó mientras el repositorio fue público
(los CSV y su historial de git) ya pudo copiarse. La protección vale desde el corte.

---

## 8. Lista para pasar a producción

- [ ] Términos y Aviso de Privacidad redactados; sin marcadores ni recuadro «Borrador»
      (`web/legal/`). El aviso necesita el domicilio completo del responsable.
- [ ] Cuenta de Stripe **activada** (datos fiscales y CLABE de depósito) con giro de software.
- [ ] Decisión del IVA en la zona fronteriza norte (ver sección 10) aplicada.
- [ ] `node scripts/stripe_configurar.mjs --webhook --produccion` con la `sk_live_`; nuevas
      variables `STRIPE_*` en el entorno *Production* de Pages (las de prueba se quedan en
      *Preview*).
- [ ] Webhook de producción con los 9 eventos y su `whsec_` como Secret.
- [ ] Una compra real de 1 estación con tu tarjeta, verificada en la cuenta y en el tablero;
      luego reembolso desde el Dashboard.
- [ ] SMTP propio con SPF/DKIM; un enlace de acceso llega a Gmail y a Outlook sin spam.
- [ ] `CP_EMISOR` lleno (lo exige el CFDI a público en general).
- [ ] `/api/salud` en producción: `"stripe": "PRODUCCION"`, `faltan: []`, corte del día.
- [ ] Corte de la sección 7 hecho y repositorio privado.
- [ ] Workers Paid activado si la cuenta de Cloudflare marca límites de CPU.
- [ ] Respaldo: Supabase → Database → Backups (en el plan gratuito, programar un `pg_dump`).

---

## 9. Operación

- **Reembolso proporcional de una anualidad.** No es automático. En Stripe → Pagos → el pago
  → Reembolsar por el monto proporcional. Luego, en la base, termina el acceso:
  `update public.subscriptions set estado='cancelada', fin=now() where stripe_checkout_session_id='cs_...';`
- **Cambiar la lista de precios.** Edita `web/js/precios.js`, sube `VERSION_LISTA` en
  `scripts/stripe_configurar.mjs`, córrelo y reemplaza las variables `STRIPE_PRICE_*`. Los
  clientes actuales conservan su precio. Actualiza la tabla de la landing: la prueba
  `tests/precios.test.mjs` falla si no coincide.
- **Ver qué pasó con un webhook.** Tabla `stripe_events`: `procesado` vacío y `error` lleno =
  falló; Stripe lo reintenta solo. También en Stripe → Webhooks → el endpoint.
- **El tablero de un cliente no carga datos.** `/api/salud` → ¿hay corte? Luego, el último
  run de Actions → paso de R2.

---

## 10. Decisiones que siguen pendientes de ti

1. **IVA en la zona fronteriza norte.** El código cobra 16% a todos. Si un cliente de la
   franja debe pagar 8%, hay que crear una segunda tasa y elegirla por código postal. Consúltalo
   con tu contador; yo no soy asesor fiscal.
2. **Titular de la cuenta de Stripe** (persona física con actividad empresarial o persona
   moral) y su RFC: define a nombre de quién se emiten los CFDI.
3. **Días de prueba** (`DIAS_PRUEBA`, 7) y **entidades por plan** (`MAX_ESTADOS_AUTOSERVICIO`, 2).
4. **Usuarios por cuenta** (`MAX_USUARIOS_POR_CUENTA`, 3).
5. **Agenda de la demo**: `DEMO_URL` vacío deja el botón en WhatsApp.
6. **Cancelación de la mensualidad.** La landing dice «30 días naturales de aviso»; el portal
   cancela al final del periodo pagado. Ajusta el texto o la regla.

## 11. Limitaciones conocidas

- La emisión del CFDI es manual hasta la fase 2 (`docs/FASE2-CFDI.md`).
- El enlace de acceso debe abrirse en el navegador donde se usará la sesión.
- Una persona puede abrir varias pruebas gratis con correos distintos. Si se vuelve un
  problema, la siguiente barrera es exigir RFC antes de la prueba.
- El tablero con sesión necesita conexión para abrir: valida la sesión y el plan con la API
  antes de arrancar, y el service worker ya no guarda copias de `/api/*`.
