# NBA Métricas en vivo

Dashboard de partidos NBA con métricas de ritmo y proyección del total, a partir de la API pública de ESPN.

> **Documentación completa** (funcionalidades, métricas con sus fórmulas y validaciones, parámetros vigentes, mantenimiento y pendientes): [DOCUMENTACION.md](DOCUMENTACION.md)

## Versión en línea

**https://freddyerazo.github.io/nba-metricas-en-vivo/** — funciona en cualquier dispositivo (ordenador, tableta o móvil), sin instalar nada. Los datos en vivo se piden a ESPN desde el propio navegador.

### Datos grabados en la nube (Cloudflare)

Lo que graba el registrador en el PC llega a la versión en línea **al momento**, sin hacer commits, a través de un Worker de Cloudflare (`cloudflare/worker.js`, almacenamiento Workers KV, plan gratuito):

- **Registrador → nube:** `tools/record-live.js` sube la línea en vivo (`live-lines`) cada minuto con partidos en juego, y el panel Rendimiento (`performance`) al cerrar la jornada (`tools/cloud-sync.js`). Si falla la red, lo anota en el log y sigue grabando.
- **Nube → página:** `js/remote.js` lee `https://nba-metricas-en-vivo.nba-metricas.workers.dev/live-lines` cada minuto y `/performance` cada 15 min. Si la nube no responde, la página usa los archivos de `data/` que vienen con ella.
- **Seguridad:** la lectura es pública (CORS abierto, solo GET). Para escribir hace falta el token secreto del Worker (`WRITE_TOKEN`), que en el PC está en `tools/cloudflare.local.json`, excluido de git. Sin él, el Worker responde 401.
- **Subida manual:** `node tools/cloud-sync.js`. **Redesplegar el Worker:** `cd cloudflare && npx wrangler@4 deploy`.

Los archivos de `data/` del repositorio se pueden seguir subiendo con `git push` como copia, pero ya no hace falta para ver los datos en el móvil.

## Uso local

Abre `index.html` con doble clic. No hace falta servidor ni instalar nada: ESPN permite las llamadas directas desde el navegador.

**Actualización automática.** No hace falta pulsar nada. El indicador de la cabecera muestra cuándo fue la última actualización y cuándo será la próxima.
- Con partidos en juego, el marcador se pide cada 5 s; la jugada a jugada cada 20 s y la línea en vivo cada 60 s, en segundo plano y sin frenar la pantalla.
- Cuando un partido está por empezar, cada 30 s; el resto del tiempo, cada 5 min.
- Se pausa con la pestaña oculta. Si falla la conexión, conserva los últimos datos y reintenta.

Medido el 23-oct-2026: el scoreboard es la fuente más rápida, y la jugada a jugada va 20–30 s por detrás. Por eso el punto actual del gráfico y el cuarto en curso se calculan con el marcador. ESPN publica con unos 25–60 s de retraso respecto a la transmisión, y eso no se puede evitar.

**Pestañas.** Hay cuatro, con contador: **En vivo** · **Por jugar** · **Finalizados** · **Clasificación**. Al abrir la app se elige sola la más relevante: En vivo si hay partidos en juego; si no, Por jugar; si no, Finalizados. Los partidos pasan de una pestaña a otra cuando empiezan o terminan. Si eliges una pestaña, se respeta tu elección.

**Tablero por partido.** Cada partido en vivo cabe en una pantalla (1440 px):
- **cabecera:** marcador, estado y parciales;
- **fila 1:** proyección del total, proyección por cuarto y mitad, y ritmo;
- **fila 2:** desglose estadístico y gráfico en vivo;
- **fila 3:** calculadora de cuarto y eficiencia por equipo;
- **fila 4:** pts/min por periodo.

Las notas largas están en los botones ⓘ.

**Mostrar solo lo que interesa:**
- El botón de flecha de cada partido oculta o muestra todo lo que hay bajo el marcador. Contraído, el partido queda en una franja con marcador y parciales.
- Los botones **Contraer todos** y **Expandir todos** actúan sobre todos los partidos a la vez.
- El menú **Paneles** elige qué información se muestra en todos los partidos (probabilidad de victoria, proyección del total, por cuarto, ritmo, gráfico, calculadora, eficiencia, pts/min). Tiene dos atajos: **Todos** y **Solo lo clave**.

Las preferencias se guardan en el navegador y se mantienen en las actualizaciones automáticas. En tableta el tablero pasa a dos columnas y en móvil se apila por orden de importancia. Los partidos por jugar se muestran en tarjetas compactas, dos por fila.

**Tema:** claro por defecto y oscuro opcional (botón de sol/luna). Cada color tiene una sola función: verde = en vivo, rojo/azul = Over/Under, naranja = la casa, tinta oscura = nuestra proyección. Solo se colorea lo que requiere atención.

## Estructura

| Archivo | Contenido |
|---|---|
| `index.html` | Página |
| `css/styles.css` | Estilos |
| `js/metrics.js` | Cálculo de métricas (funciones puras, con pruebas) |
| `js/api.js` | Conexión con ESPN: directa, con proxy de respaldo y tiempo máximo por petición |
| `js/app.js` | Interfaz y actualización automática |
| `tests/` | Pruebas de `metrics.js` con datos reales de ESPN |

Para ejecutar las pruebas (requiere Node 18 o superior):

```
node --test tests/metrics.test.js
```

Actualmente: **79 pruebas, todas correctas**: `node --test tests/metrics.test.js tests/standings.test.js tests/production.test.js` (en Node 24, `node --test tests/` no funciona). `tests/production.test.js` contiene 5 pruebas de aceptación con partidos reales: coherencia matemática, cobertura de los rangos por tramo, calibración de las probabilidades (incluido el hándicap alternativo), comparación con las alternativas e integración. Hay que pasarlas antes de publicar cambios en las métricas.

## Métricas

**Tiempo jugado.** Se usa `status.clock`, que ESPN envía como segundos exactos restantes del periodo. Si falta, se interpreta el reloj en texto (`11:32` o `45.2`). Cada cuarto dura 12 min y cada prórroga 5 min.

**Pts/min.** Puntos combinados divididos entre los minutos jugados. El color compara el ritmo con el esperado según la línea O/U del partido (±5 %), no contra un umbral fijo.

**Últimos 6 min.** Ritmo reciente, calculado con el marcador de la jugada a jugada.

**Posesiones / 48 (pace).** Las posesiones se estiman con la fórmula de Basketball-Reference: `FGA + 0.4·FTA − 1.07·(ORB/(ORB+DRB rival))·(FGA−FGM) + TOV`, promediando ambos equipos y normalizando a 48 minutos.

**Pts/100 posesiones.** Eficiencia ofensiva. A diferencia de Pts/min, separa "juegan rápido" de "anotan bien".

**TS%.** True shooting: `PTS / (2·(FGA + 0.44·FTA))`.

**xPts y Real−xPts.** Puntos que habrían salido de esos mismos tiros con los porcentajes medios de la liga. Una diferencia grande y positiva indica que el acierto está por encima de lo normal, y ese tipo de ritmo suele bajar.

**Proyección del total** (incluye la prórroga esperada, que es como se liquidan los totales):
- *Proyección:* `puntos actuales + (línea/48) · minutos restantes + ajuste final`. Con 1.663 partidos, el ritmo en vivo no predice lo que falta, así que pesa 0. El modo bayesiano que la app usó entre el 20-nov y el 23-dic se retiró porque tenía más error (ver DOCUMENTACION 4.3).
- *Ajuste final:* puntos extra por faltas intencionales y prórroga desde el minuto 42, según la diferencia en el marcador. Por ejemplo, con el partido a 0–3 puntos a falta de un minuto se suman unos 5.7.
- *Rangos 68 % y 90 %:* medidos con los errores reales en cada minuto de juego y según la diferencia en el marcador, así que cubren lo que prometen en todo el partido: en 2026-27, entre el 66 % y el 71 % para el de 68 % en todos los tramos. Con la fórmula anterior cubrían el 63 % en el Q2 y el 75 % en los últimos minutos.
- *P(Over / Under):* probabilidad de que el total final supere la línea.
- *Lineal:* el ritmo actual extendido a los minutos restantes. Se muestra solo como referencia.

## Calibración

Los parámetros del modelo están en `js/calibration.js`, que se genera con datos reales:

```
node tools/collect.js 2025-10-21 2026-06-30   # descarga partidos a data/games.jsonl (reanudable)
node tools/collect.js --backfill-lines         # completa líneas O/U que falten
node tools/calibrate.js                        # informe: ajusta antes del 15-feb y valida después
node tools/calibrate.js --write                # regenera js/calibration.js con toda la temporada regular
```

Resultados con la temporada 2025-26 (1.228 partidos de temporada regular y 81 de playoffs, validando con partidos que el modelo no vio al ajustarse):

| Error típico (RMSE) del total proyectado | Min 12 | Descanso | Min 47 |
|---|---|---|---|
| Lineal (dashboard original) | 28.1 | 18.6 | 5.7 |
| Mezcla con K = 12 (primera versión) | 19.2 | 16.2 | 5.7 |
| Línea + ajuste final (actual) | **15.8** | **13.9** | **4.8** |

- El peso óptimo del ritmo en vivo resultó ser ≈ 0 en todos los minutos. Un tramo de anotación alta o baja no anticipa cómo se jugará lo que queda; la línea de cierre ya resume casi toda la información útil.
- Cobertura real de los rangos: 69.8 % para el de 68 % y 90.2 % para el de 90 %. Antes cubrían 59 % y 82 %.
- P(Over) tiene un Brier de 0.145 (0.25 equivaldría a lanzar una moneda). Está razonablemente calibrada, con desviaciones de hasta unos 5 puntos porcentuales en los tramos medios.
- El total final se desvía de la línea en ±18.7 puntos (desviación típica).

Conviene recalibrar al avanzar la nueva temporada.

### Pestaña "Clasificación"

Muestra la tabla de posiciones por conferencia, tomada de ESPN (`/apis/v2/sports/basketball/nba/standings`; ojo, va en `/apis/v2/` y no en `/apis/site/v2/`). Incluye G, P, %, partidos detrás, local, visita, últimos 10, racha, puntos a favor y en contra, y diferencia. Marca las zonas de playoffs (1–6) y de play-in (7–10). Se actualiza cada 5 minutos mientras está abierta.

**Contraste automático.** La app recalcula la tabla partido a partido con los resultados finales de ESPN de cada día de la temporada, y la compara equipo por equipo en G-P, local, visita, últimos 10, racha y puntos. Cada fila lleva una de estas marcas:
- **✓** coincide;
- **≈ Menor** diferencia de ±2 en puntos totales, por correcciones de marcador;
- **✗ Revisar** no coincide (el detalle aparece al pasar el ratón).

Los días ya cerrados se guardan en el navegador, así que solo se vuelven a pedir hoy y ayer.

Reglas oficiales que aplica el recálculo, comprobadas con la temporada 2025-26 completa (1.234 partidos, con los 30 equipos idénticos en G-P, local, visita, últimos 10 y racha):
- la final de la Copa NBA (tipo de competición "CC" en ESPN) no cuenta;
- los partidos en campo neutral (México, Europa…) cuentan para G-P, pero no como local ni como visitante.

**Limitación:** es un contraste de consistencia dentro de ESPN. Las fuentes independientes probadas no se pueden consultar automáticamente desde la app:
- NBA.com (cdn y stats) bloquea las peticiones de fuera de nba.com;
- TheSportsDB no da la tabla NBA con la clave gratuita;
- balldontlie pide clave;
- Google no tiene API para esto.

Para la comprobación externa, la pestaña trae enlaces a Google, NBA.com y ESPN.

Pruebas: `node --test tests/standings.test.js`

### Probabilidad de victoria y margen en vivo

Bajo el marcador de cada partido, tanto en vivo como antes de empezar, aparecen:
- la probabilidad de victoria de cada equipo;
- el margen final proyectado, con un rango del 80 %;
- la probabilidad de que el local cubra el spread;
- como referencia, la probabilidad que publica ESPN.

El modelo sigue el estilo de Inpredictable: margen final = margen actual + k·(−spread)·(tiempo restante/48) + un error normal con σ = √(a²·rem/48 + b²). Para quién gana se usa un peso del spread y una escala de σ propios, ajustados por log-loss. Para el margen y para cubrir el spread se usa el modelo del margen, porque con el ajuste de "quién gana" el favorito salía cubriendo el 55 %, y en 2025-26 cubrió el 49.3 %.

Calibración: `node tools/calibrate-winprob.js` (informe) y `--write` (genera `js/winprob-cal.js`).

Resultados en validación (410 partidos):
- Brier 0.110 con spread frente a 0.147 sin él (0.25 = moneda al aire); en 2026-27, 0.155 frente a 0.172;
- el rango del 80 % del margen se mide por minuto y cubre el 79–82 % en todos los tramos (antes, el 88 % en los últimos 6 min);
- P(cubrir el spread) lleva una escala de colas: sin ella decía 75–85 % cuando ocurría el 63–74 %.

Aviso: a partir de febrero los favoritos ganaron mucho más que antes (77 % frente a 65 %), así que conviene recalibrar cada mes.

### Pestaña "Rendimiento"

1. **Modelo frente al resultado.** Para cada partido terminado, rehace la proyección del total en el descanso, al final del Q3 y a mitad del Q4, y la compara con el final y con la línea en vivo grabada. Muestra también la proyección de cada cuarto, si cayó en su rango, y el favorito en el descanso. Los datos están en `data/performance.js`. El registrador los actualiza al cerrar cada jornada, y se pueden generar a mano con `node tools/build-performance.js [desde] [hasta]`. Para cubrir toda la temporada actual: `node tools/build-performance.js 2026-10-20 2026-11-30` (actualizado a 298 partidos el 30-nov-2026; la temporada empezó el 20-oct). Solo se vuelven a pedir los partidos nuevos o grabados en vivo; `--all` fuerza recalcularlos todos.
2. **Señales registradas.** En la calculadora de cuarto, el botón **Registrar señal** guarda la cuota y la probabilidad del modelo. Al terminar el cuarto se liquida sola (`M.settleSignal`) y suma aciertos y beneficio a 1 unidad, sin dinero real. Se guardan en el navegador.

### Gráfico en vivo

Cada partido en curso o terminado muestra cómo evoluciona la proyección del total, minuto a minuto. Se reconstruye con la jugada a jugada, así que el gráfico está completo aunque abras la página a mitad del partido. Muestra:
- la proyección, con sus rangos de 68 % y 90 %;
- la línea en vivo (escalonada);
- la línea previa;
- el total final, cuando el partido termina.

Al pasar el cursor, o con las flechas del teclado, se ven los valores de cada minuto. "Ver datos" abre la tabla con un punto cada 3 minutos.

La línea en vivo solo se dibuja donde de verdad se observó. Viene de dos fuentes:
- lo que vio el navegador mientras la página estaba abierta (`localStorage`);
- lo que grabó el registrador, que lo exporta a `data/live-lines.js`. Para regenerarlo a mano: `node tools/record-live.js --export-lines`.

### Proyección por cuarto y por mitad

Cada partido, antes de empezar y en juego, muestra los puntos esperados de Q1–Q4 y de H1 y H2, en total y por equipo, con un rango del 80 %:
- **cuarto terminado:** el resultado real;
- **cuarto en curso:** lo anotado más lo que falta, con la distribución empírica de puntos en el tiempo que le queda al cuarto;
- **cuarto por jugar:** la distribución de un cuarto completo;
- **mitades:** la suma de sus cuartos.

### Pts/min por periodo (panel "Pts/min")

Muestra el ritmo en puntos por minuto de cada cuarto y de cada mitad. Las mitades (H1 y H2) tienen este comportamiento:
- **mitad con datos completos** (Q2 ya empezó para H1, Q4 para H2): muestra los pts reales acumulados y el ppm real;
- **mitad parcial** (solo Q1 para H1, solo Q3 para H2): muestra la etiqueta **"proy."** en naranja, el ppm actual, y `~130 pts`: lo anotado más lo esperado del cuarto que falta, con la misma distribución calibrada que "Por cuarto y por mitad". Antes era el ritmo × 24 min, con un error medio un 25 % mayor.

Todo se ajusta a la línea O/U y al spread del partido (`M.periodProjections`, con las mismas distribuciones que la calculadora). Las prórrogas no se incluyen.

Validación con 410 partidos de 2025-26 que el modelo no vio (`node tools/build-quarter-dist.js`), proyectando antes del partido, en el descanso y a mitad del Q3:
- sesgo entre −0.1 y +1.3 puntos;
- error medio ≈ 6.5–7.5 pts por cuarto, 9–10.5 por mitad y 3.4–4.8 por equipo y cuarto;
- el rango del 80 % contuvo el resultado entre el 79 % y el 83 % de las veces.

Para lograrlo, el rango usa los percentiles 12–88 en los cuartos y 10–90 en las mitades (en el Q4, el 10–90 cubría el 83–85 %). Con puntos enteros, el 10–90 quedaba ancho en Q1–Q3 (≈84 %). El Q4 tiene colas más largas, y en las mitades los dos cuartos de un mismo partido están correlacionados.

### Calculadora de mercados de cuarto

En cada partido en vivo hay una calculadora para el total del cuarto, el total de un equipo y el hándicap del cuarto. Se escriben la línea y las dos cuotas, y la app devuelve:
- la probabilidad según el modelo;
- la cuota justa;
- la probabilidad que implica la casa, sin su margen;
- el valor esperado de cada lado.

Usa el cuarto en curso; durante una pausa, el siguiente.

- **Modelo:** distribución empírica de los puntos anotados en el tiempo que le queda al cuarto (Q1–Q3 juntos, Q4 aparte), medida en la temporada 2025-26 e interpolada cada 10 s. Se desplaza según la línea O/U y el spread previos del partido.
- **Validación** (`node tools/build-quarter-dist.js`, ajusta antes del 15-feb y valida después): 147.600 predicciones con diferencias de 1.3 puntos porcentuales o menos entre lo predicho y lo ocurrido. Usar el contexto del partido mejora el Brier en los tres mercados: total 0.178 → 0.175, equipo 0.219 → 0.215, hándicap 0.199 → 0.195.
- **Límites:** no conoce alineaciones, lesiones, faltas acumuladas ni el ritmo del partido. Con mucho tiempo por jugar, un valor alto suele significar que la casa tiene información que el modelo no tiene. Además, la cuota tiene que ser del mismo momento que el marcador.
- **Regenerar:** `node tools/build-quarter-dist.js --write` → `js/quarter-dist.js`

### Panel Hándicap (partido completo, líneas alternativas)

Muestra una sola fila: la línea .5 **más pareja** según el modelo (la más cercana al 50 % para los dos equipos), con la probabilidad de cubrir de cada equipo y su **cuota justa** (sin margen). Debajo se pueden escribir una línea cualquiera y las dos cuotas de la casa para ver la probabilidad del modelo, la de la casa sin margen y el **valor esperado**. Se ve antes del partido y en vivo.

- **Modelo** (`M.handicapProb`, `M.handicapLadder`): margen final del modelo de victoria (margen actual + lo que el spread anticipa para el tiempo restante) con σ medida por minuto (`marginQ80`). En la propia línea del spread previo la σ es la de "cubre" (× `coverScale`), así que ambos coinciden. Desde ahí va bajando hasta la σ medida, que alcanza a 8 puntos de la línea. Se mezcla la σ, no la probabilidad, para que la probabilidad baje siempre al subir la línea.
- **Líneas enteras:** devolución si el margen cae justo en la línea. **−0.5, 0 y +0.5** son la misma apuesta (no hay empates en la NBA).
- **Validación** (1,18 M de pares estado-línea de 2025-26 y 2026-27, con líneas hasta ±16 del margen proyectado y ±12 del spread):
  - con la σ de "cubre" (× 1.24) en todas las líneas: error de calibración del 3.2 %, que sube al 6 % a más de 12 pts del spread;
  - solo con la σ medida: 2.6 % junto al spread;
  - con la mezcla: **0.7 % global** y 0.8–0.9 % junto al spread.

  Prueba de aceptación 3b: 1.4 % y 0.7 % en los tramos de validación.
- **Diferencia con la franja:** las líneas ±0.5 equivalen a ganar el partido. La franja usa para eso un modelo afinado solo para la victoria (log-loss 0.347 frente a 0.360) y puede diferir unos puntos.
- **Límites:** los mismos que la calculadora de cuarto (lesiones, faltas, rotaciones, cuotas del mismo momento).

### Variables probadas y descartadas

Sobre la proyección actual se probó, minuto a minuto, si alguna de estas variables reducía el error en los partidos de validación. Ninguna lo hizo, así que no se usan:

| Variable | Cambio en el RMSE de validación |
|---|---|
| Spread antes del partido | empeora (+0.03) |
| Diferencia actual en el marcador | empeora (+0.01) |
| Diferencia frente a la esperada por el spread | empeora (+0.01) |
| Ritmo de los últimos 6 min | −0.02 (ruido) |
| Ritmo acumulado del partido | −0.005 (ruido) |

El efecto de la diferencia en el marcador al final del partido ya lo recoge el ajuste de final.

### Línea en vivo

Para los partidos en curso, la app muestra la línea en vivo de DraftKings (API `sports.core` de ESPN, con hasta ~2 min de retraso). Al lado aparece nuestra proyección y la P(Over) para esa línea. La proyección sigue usando la línea previa, porque es con la que se calibró.

ESPN no guarda el historial de la línea en vivo, así que para saber si conviene incorporarla hay que grabarla durante los partidos:

```
node tools/record-live.js      # dejar corriendo durante la jornada → data/live_snapshots.jsonl
node tools/evaluate-live.js    # compara nuestra proyección, la línea en vivo y su mezcla
```

**Evaluada el 23-dic-2026 con 159 partidos de 2026-27: no se incorpora.** Nuestra proyección acierta más que la línea en vivo (error típico 11.7 frente a 11.8 en general, y 6.8 frente a 7.3 en el Q4, validando con partidos posteriores al ajuste). Mezclar las dos no mejora de forma fiable: la ganancia fuera de muestra es de 0.03 puntos y su intervalo incluye el cero. Conviene repetirla con más partidos al final de la temporada.

**Grabación automática.** La tarea de Windows *"NBA - Registrar lineas en vivo"* lanza el registrador todos los días a las 11:00, sin ventana, y lo relanza cada 30 min hasta las 02:00 por si el proceso se cierra (apagado, cierre de sesión). Si el PC estaba apagado a esa hora, arranca al encenderlo. Graba la jornada de ESPN (hora del Este; cambia de día a las 06:00) e impide la suspensión del PC desde 45 min antes del primer partido. Al cerrar la jornada deja una marca en `data/logs/` para que los relanzamientos salgan sin hacer nada. Si no hay partidos, termina enseguida; si los hay, espera a que empiecen y se cierra al acabar el último. Solo puede correr un registrador a la vez (candado en `data/logs/record-live.lock`) y cada uno graba una sola jornada: si el PC estuvo suspendido y la jornada cambió, se cierra y la tarea lanza otro. Lo que va haciendo queda en `data/logs/record-live.log`.

- Reinstalar o actualizar la tarea: `powershell -ExecutionPolicy Bypass -File tools\install-task.ps1`
- Quitarla: `Unregister-ScheduledTask -TaskName "NBA - Registrar lineas en vivo"`
- Mientras el PC está suspendido no se graba. Los partidos con huecos se pueden evaluar igual, porque cada instantánea es independiente.

## Limitaciones conocidas

- En 2025-26, 252 partidos solo tenían la línea de ESPN BET (desde la API `sports.core`).
- 7 partidos con huecos en la jugada a jugada de ESPN y el partido del All-Star quedan excluidos de la calibración.
- Las métricas de ritmo y eficiencia (posesiones, Pts/100, xPts) describen el partido, pero no se usan en la proyección.
