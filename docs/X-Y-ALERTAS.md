# Publicaciones en X y alertas por correo

Dos niveles de la misma lectura del mercado, con datos del mismo corte:

| | Publicación en X | Alerta por correo |
|---|---|---|
| Para quién | Cualquiera: prospectos y clientes | Clientes con plan contratado (no la prueba gratis) |
| Alcance | Nacional y estatal, **sin nombrar estaciones** | Las estaciones que el cliente vigila y su radio |
| Qué dice | Promedio nacional y su cambio; cuántas estaciones publican en el tope del compromiso voluntario o arriba; el centavo más poblado; el movimiento estatal más grande | Sus cambios de precio; cada competidor de su radio que movió precio al menos su umbral, con nombre, distancia y antes → hoy; si su precio está en el tope o arriba |
| Cuándo | Una vez por corte, después del corte diario | Un correo por corte, solo si hubo algo que contar |
| Código | `scripts/publicar_x.py` | `scripts/alertas_suscriptores.py`, `functions/api/alertas.js`, `functions/api/interno/alertas.js` |

Las dos corren en `.github/workflows/publicar-x.yml`, que arranca solo cuando termina bien el
workflow «Actualizar precios de combustibles». **Nada se publica ni se envía hasta que lo
habilites** (abajo). Mientras tanto, cada día queda el borrador del post en el resumen de la
corrida (pestaña *Actions*).

> `workflow_run` solo se dispara desde la rama principal: el flujo automático empieza a correr
> cuando la rama `saas-suscripcion` se fusiona con `main`. Antes de eso puedes probarlo con
> **Run workflow** desde la pestaña Actions eligiendo la rama.

---

## 1. Qué publica en X

Ejemplo real, corte del 8 de diciembre de 2026 (sin enlace):

```
Precios al público · corte 8 dic 2026
Promedio nacional: Regular $23.69 · Premium $28.58 · Diésel $26.98
57.0% vende diésel en $27.00 o más (pacto voluntario: menos de $27.00).
Fuente: CNE, 13,830 estaciones.
LB GAS 23 · Monitor de Precios #gasolina
```

- **Día normal:** resumen. El dato de distribución se alterna por día (diésel en el tope o
  arriba / el porcentaje en $23.99 exacto) para no repetir la misma frase.
- **Día con alerta:** si el promedio nacional se mueve ≥ $0.05, si el porcentaje en el tope o
  arriba cambia ≥ 1 punto, o si un estado (con 30 estaciones o más) se mueve ≥ $0.20, el post
  abre con «Alerta · …» sobre el evento más fuerte. Umbrales ajustables (sección 3).
- Cada cifra sale de `historico.csv`, `fallback.csv` o `movimientos.csv` del mismo corte; los
  topes, de `TOPE_ESTRATEGIA` en `index.html`, con el mismo criterio del tablero (precio ≥ tope).
- La Estrategia Nacional se describe como **pacto voluntario**. Nunca «multa», «ilegal» ni
  «incumplimiento»: lo vigila una prueba automática.
- No nombra estaciones ni grupos operadores: el detalle es lo que se vende.
- Si el corte trae menos de 10,000 estaciones o tiene más de 3 días, no publica.
- Un corte se publica una sola vez: `publicaciones_x.csv` guarda cada post (fecha del corte,
  tipo, id y texto). **Es acumulativo: no viaja en los ZIP de entrega.**
- Siempre cabe en 280 caracteres: si sobra texto, se quitan primero las líneas menos
  importantes (probado con 300 combinaciones de cifras).

### Costo

La API de X cobra por uso. Según su página de precios (consultada el 10 de diciembre de 2026),
un post sin enlace cuesta mucho menos que uno con enlace. Por eso **el enlace va apagado por
omisión**: con un post diario sin enlace el costo mensual es de centavos de dólar. Fija un
límite de gasto en la consola de desarrollador de X.

## 2. Qué recibe el cliente por correo

En **Mi cuenta → Alertas por correo** el titular elige hasta tantas estaciones como tenga
contratadas (búsqueda por razón social, municipio o permiso dentro de sus entidades), el cambio
mínimo de un competidor para avisarle (de $0.01 a $5.00; $0.10 por omisión) y si quiere copia
para los usuarios de su cuenta.

Cada mañana, después del corte, por cada estación vigilada:

- su precio de hoy y sus propios cambios respecto al corte anterior;
- los competidores a su radio o menos (5 km por omisión, en línea recta) que movieron precio
  al menos el umbral: razón social, municipio, distancia, producto, antes → hoy (hasta 10; el
  resto, en el tablero);
- si su Regular o su diésel están en el tope del compromiso voluntario o arriba.

Si no hubo cambios, **no llega correo** (queda anotado como «sin novedad»). Pie: fuente CNE,
fecha del corte, «no estima márgenes ni pronostica precios».

Quien está en **prueba gratis** ve la sección con la invitación: «Con un plan contratado
recibes cada mañana…». Ese es el enriquecimiento al contratar. Para incluir las alertas en la
prueba: `ALERTAS_EN_PRUEBA=si` en Cloudflare Pages.

---

## 3. Configuración

### X

1. Con la cuenta de la marca en X, entra a <https://developer.x.com>, crea un proyecto y una
   app, y compra créditos (fija un límite de gasto).
2. En la app: **User authentication settings → App permissions: Read and write**. Después
   (no antes) genera **Access Token and Secret**: si los generas antes de dar permiso de
   escritura, salen de solo lectura y X rechaza el post con 403.
3. En X: Configuración → Tu cuenta → Información de la cuenta → **Automatización**: marca la
   cuenta como automatizada (lo piden las reglas de X para bots).
4. GitHub → Settings → Secrets and variables → Actions:
   - **Secrets:** `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET`
   - **Variables (opcionales):**

     | Variable | Por omisión | Qué hace |
     |---|---|---|
     | `X_PUBLICAR` | (vacía) | `si` = publica solo después de cada corte |
     | `X_ENLACE` | (vacía) | URL al final del post (encarece cada post) |
     | `X_ETIQUETAS` | `#gasolina` | `ninguna` para quitarlas |
     | `X_FIRMA` | `LB GAS 23 · Monitor de Precios` | `ninguna` para quitarla |
     | `X_UMBRAL_NACIONAL` | `0.05` | pesos |
     | `X_UMBRAL_ESTATAL` | `0.20` | pesos |
     | `X_UMBRAL_TOPE_PP` | `1.0` | puntos porcentuales |

5. Prueba: Actions → «Publicar en X y enviar alertas» → **Run workflow** → `borrador`. Revisa
   el texto en el resumen. Luego una vez con `publicar`. Si sale bien, crea `X_PUBLICAR = si`.

### Alertas por correo

1. Supabase → SQL Editor: ejecuta `supabase/migrations/20261210000000_alertas.sql`.
2. Genera un token largo, por ejemplo con `openssl rand -hex 32`.
3. Cloudflare Pages → Variables and Secrets: **Secret** `ALERTAS_TOKEN` con ese valor.
4. Resend (<https://resend.com>): verifica el dominio `lbgas.mx` (si ya lo usas como SMTP de
   Supabase, es el mismo) y crea una API key.
5. GitHub → Secrets: `ALERTAS_TOKEN` (el mismo valor) y `RESEND_API_KEY`. Variables:
   `SITIO_URL = https://monitor.lbgas.mx` y `ALERTAS_REMITENTE = LB GAS 23 <alertas@lbgas.mx>`.
6. Prueba sin enviar: `python3 scripts/alertas_suscriptores.py --origen . --sin-enviar` con
   `SITIO_URL` y `ALERTAS_TOKEN` en el entorno.

Sin esos valores, el trabajo diario termina en verde con el aviso «no hay alertas que enviar
todavía».

## 4. Probarlo hoy, sin cuentas

En la demostración de Codespaces (`docs/SAAS.md` §5.1 bis): entra como el cliente con cortesía
→ Mi cuenta → Alertas por correo → agrega estaciones → Guardar → en `/demo/` pulsa «Ver los
correos de alertas del corte». Muestra el correo que recibiría, con datos reales del corte.

Y el post: `python3 scripts/publicar_x.py --origen .` imprime el borrador del día.

## 5. Pruebas automáticas

- `python3 -m unittest discover -s tests -p "test_*.py"` — 14 pruebas: cifras recalculadas
  de forma independiente, 280 caracteres, ninguna estación nombrada, vocabulario del pacto
  voluntario, firma OAuth contra el ejemplo publicado por X, publicación única por corte,
  borrador sin llamadas a la red, radio y umbral de las alertas recontados, HTML escapado.
- `node --test tests/*.test.mjs` — incluye `alertas.test.mjs`: la prueba gratis no trae
  alertas, validación de permisos y del tope de estaciones, token del endpoint interno,
  reserva idempotente y reintento de un envío fallido.

Las dos corren en GitHub Actions en cada push (`.github/workflows/pruebas.yml`).
