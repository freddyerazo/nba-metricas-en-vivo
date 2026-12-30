# NBA & Analytics: documentación del proyecto

**Estado al 27 de diciembre de 2026** · Auditoría estadística y calibración con dos temporadas (v3) · panel Hándicap.
Repositorio: `nba-metricas-en-vivo` · versión en línea en GitHub Pages (ver README).

---

## 1. Resumen

Aplicación web local para seguir partidos de la NBA en vivo con **métricas calibradas con datos reales**:
- proyección del total de puntos;
- proyección por cuarto y por mitad;
- probabilidad de victoria y margen final;
- calculadora de mercados de cuarto;
- gráfico en vivo;
- clasificación contrastada;
- panel que mide el rendimiento del propio modelo.

Nació del archivo `nba_live_dashboard_6.html`, cuyos cálculos de ritmo fallaban en el último minuto de cada cuarto y en el descanso. Se rehízo por completo. Todos los parámetros del modelo se ajustaron con la temporada 2025-26 y se validaron con partidos que el modelo no había visto.

**Cómo usarla:** abrir `index.html` con doble clic. No necesita servidor ni instalación: ESPN permite llamadas directas desde el navegador. Las herramientas de datos (`tools/`) necesitan Node 18 o superior (se usó Node 24).

**Pruebas:** 75 automáticas, todas correctas: 70 unitarias (`metrics.test.js`, `standings.test.js`) y 5 de aceptación con partidos reales (`production.test.js`). Comando: `node --test tests/metrics.test.js tests/standings.test.js tests/production.test.js`. **Antes de publicar cualquier cambio en las métricas hay que pasar `node --test tests/production.test.js`.**

---

## 2. Funcionalidades

### 2.1 Pestañas
| Pestaña | Contenido |
|---|---|
| **En vivo (n)** | Partidos en juego, incluido el descanso. Cada uno en formato tablero. |
| **Por jugar (n)** | Tarjetas compactas, dos por fila: hora, línea O/U, ritmo implícito, probabilidad de victoria previa y proyección por cuarto. |
| **Finalizados (n)** | Partidos terminados, con su resultado frente a la línea y el gráfico de cómo evolucionó la proyección. |
| **Rendimiento** | El modelo frente a los resultados reales y el registro de señales de la calculadora. |
| **Clasificación** | Tabla de posiciones de ESPN contrastada automáticamente partido a partido. |

Al abrir la app se elige sola la pestaña más útil: En vivo si hay partidos en juego; si no, Por jugar; si no, Finalizados. Si el usuario elige una pestaña, se respeta. Las flechas de fecha permiten ver otros días.

### 2.2 Tablero del partido en vivo (una pantalla a 1440 px)
```
Cabecera: [▾] equipos · marcador · estado · parciales por cuarto
Franja:   probabilidad de victoria · margen proyectado · cubre el spread · ESPN
Fila 1:   Proyección del total │ Por cuarto y por mitad │ Ritmo
Fila 2:   Desglose estadístico (z-score, incertidumbre, racha) │ Gráfico en vivo
Fila 2b:  Calculadora de cuarto
Fila 3:   Hándicap (líneas alternativas) │ Pts/min por periodo
Fila 4:   Eficiencia por equipo
```
- **Tableta:** el tablero pasa a dos columnas. **Móvil:** los paneles se apilan por orden de importancia.
- **Explicaciones:** las notas largas están en los botones ⓘ.
- **Contraer:** el botón de flecha de cada partido oculta todo lo que hay bajo el marcador. Hay botones **Contraer todos** y **Expandir todos**.
- **Menú Paneles:** elige qué bloques se muestran en todos los partidos. Atajos: **Todos** y **Solo lo clave**, que deja probabilidad de victoria, proyección del total y por cuarto.
- **Preferencias:** las de vista, tema y señales se guardan en el navegador (`localStorage`).

### 2.3 Actualización automática
| Situación | Frecuencia |
|---|---|
| Algún partido en juego | marcador cada **5 s**; jugada a jugada cada 20 s y línea en vivo cada 60 s, en segundo plano |
| Un partido empieza en ≤ 10 min o ya debería haber empezado | 30 s |
| Resto del tiempo | 5 min |

- **Indicador:** muestra "Actualizado hace X s · próxima en Y s".
- **Pestaña oculta:** se pausa y se actualiza al volver.
- **Sin conexión:** conserva los últimos datos y reintenta a los 15, 30, 60 s y luego cada 2 min.
- **Vigilante:** si el navegador retrasa el temporizador, el reloj de estado lanza la actualización.
- **Sin parpadeos:** solo hay animación de entrada en la primera carga o al cambiar de día.

---

## 3. Fuentes de datos

Todas son APIs públicas e **internas** de ESPN: no tienen documentación oficial y pueden cambiar sin aviso.

| Dato | Endpoint | Uso |
|---|---|---|
| Marcador y estado | `site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard[?dates=AAAAMMDD]` | fuente principal en vivo |
| Detalle del partido | `.../summary?event={id}` | jugada a jugada, box score, línea O/U previa (pickcenter), probabilidad de ESPN, lesiones |
| Líneas previa y en vivo | `sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/{id}/competitions/{id}/odds` | DraftKings, y "DraftKings - Live Odds" para la línea en vivo |
| Clasificación | `site.api.espn.com/apis/v2/sports/basketball/nba/standings` (va en **/apis/v2/**, no en /apis/site/v2/) | pestaña Clasificación |

- **Acceso desde el navegador:** todas responden con `Access-Control-Allow-Origin: *`. Hay un proxy de respaldo (corsproxy.io) por si falla la llamada directa.
- **Bloqueo a navegadores automatizados:** ESPN bloquea el navegador sin ventana ("HeadlessChrome"). Las pruebas automáticas usan un identificador de navegador normal.
- **Mediciones del 23-oct-2026** (72 muestras, partido CHI–MIL):
  - tiempos de respuesta: scoreboard ~0.3 s, jugada a jugada ~0.3 s, línea en vivo ~0.7 s (máx. 3.3 s);
  - la **jugada a jugada va 20–30 s por detrás del scoreboard**: no coincidían en el 58 % de las muestras;
  - ESPN publica con **25–60 s de retraso** respecto a la transmisión, y no se puede evitar;
  - la caché de ESPN es de 6 s para el scoreboard y de ~108 s para la línea en vivo.
- **Fuentes evaluadas y descartadas:**
  - NBA.com (cdn y stats): bloquea las peticiones fuera de nba.com;
  - TheSportsDB: sin tabla NBA con la clave gratuita;
  - balldontlie: pide clave;
  - Google: no tiene API;
  - Pinnacle: cerró su API pública el 23-jul-2025.
- **Alternativa de pago evaluada:** The Odds API (solo lectura; mercados de cuarto e histórico desde 2023). No se integró.

---

## 4. Métricas

### 4.1 Tiempo de juego y reloj
- **Base:** `status.clock`, en segundos restantes del periodo. Si falta, se interpreta `displayClock` en sus dos formatos: `"11:32"` y `"45.2"`.
- **Duración:** 12 min por cuarto y 5 min por prórroga. Tiempo jugado = periodos anteriores + (duración − restante).
- **Pausas:** `STATUS_HALFTIME` y `STATUS_END_PERIOD` no marcan ningún periodo como "en curso".
- **Reloj atascado:** con el partido en juego, ESPN a veces deja el reloj en `0.0` (visto en DEN–OKC el 22-oct). En ese caso se usa el reloj de la última jugada; si no hay jugadas del periodo, se asume su inicio. En pantalla aparece con asterisco (`10:45*`).
- **Parciales coherentes:** el cuarto en curso se calcula como marcador total − cuartos cerrados, porque ESPN a veces publica los parciales a destiempo.

### 4.2 Ritmo y eficiencia (descriptivas, no alimentan la proyección)
| Métrica | Definición |
|---|---|
| Pts/min | puntos combinados ÷ minutos jugados |
| Nivel de ritmo | comparación con lo esperado por la línea (línea/48): ▼ ≤ −5 %, ● en línea, ▲ ≥ +5 % |
| Últimos 6 min | puntos en la ventana de 6 min de juego (jugada a jugada) ÷ 6 |
| Posesiones | fórmula de Basketball-Reference: `FGA + 0.4·FTA − 1.07·(ORB/(ORB+DRB rival))·(FGA−FGM) + TOV`, media de ambos equipos |
| Posesiones/48 (pace) | posesiones ÷ minutos × 48 |
| Pts/100 posesiones | eficiencia ofensiva media |
| TS% | `PTS / (2·(FGA + 0.44·FTA))` |
| xPts | puntos esperados con % medios de liga medidos en 421 partidos de 2026-27 (2P 53.9 %, 3P 35.6 %, TL 77.9 %). Con los anteriores (54/36/78) salía −0.6 pts por equipo |
| Real − xPts | si es grande y positivo, el acierto está inflado y el ritmo suele bajar (aviso desde ±8 pts combinados) |
| Pts/min por periodo | por cuarto y por mitad, con los segundos reales jugados del periodo en curso. **H1 y H2 muestran proyección** ("proy.", naranja) cuando la mitad solo tiene un cuarto jugado: lo anotado + lo esperado del cuarto que falta, con la misma distribución calibrada que "Por cuarto y por mitad" (antes era ppm × 24 min: error medio 8.9–9.6 pts frente a 6.6–7.3 ahora). Cuando el segundo cuarto ya tiene datos, muestra los pts reales acumulados. |

### 4.3 Proyección del total de puntos (incluye la prórroga esperada)
```
Proyección = puntos actuales + (línea/48) · minutos restantes + ajuste final
```
- **Ritmo de lo que falta: el de la línea.** Con 1.663 partidos (2025-26 y 2026-27) el peso óptimo del ritmo en vivo sigue siendo ≈ 0: un tramo de anotación alta o baja no anticipa lo que queda. La "Lineal" (ritmo actual extendido) se muestra solo como referencia.
- **Modo bayesiano retirado (dic-2026).** Entre el 20-nov y el 23-dic la app mostraba una "proyección bayesiana fusionada" que daba al ritmo en vivo un peso de t/(t+48): 33 % en el descanso. Nunca se había validado. Con 845 partidos de validación tuvo más error en todos los tramos (RMSE 13.99 frente a 13.58 en 2025-26 y 13.65 frente a 13.23 en 2026-27), y su P(Over) se pasaba de confiada: cuando decía 80–90 %, ocurría el 79–81 %. La función `bayesPosteriorRate` queda en `metrics.js` solo como referencia.
- **Ajuste final (faltas, tiros libres, prórroga):** puntos extra según los minutos restantes y la diferencia en el marcador, interpolados por minuto. Tabla vigente (1.663 partidos):

  | Minuto | dif 0–3 | 4–6 | 7–10 | 11+ |
  |---|---|---|---|---|
  | 42 | +2.95 | +1.69 | +1.25 | −0.54 |
  | 44 | +3.67 | +3.12 | +1.95 | −0.29 |
  | 45 | +4.39 | +3.39 | +2.01 | −0.18 |
  | 46 | +5.07 | +3.96 | +2.14 | −0.10 |
  | 47 | +5.81 | +4.03 | +1.72 | −0.64 |

  Sin tiempo restante el ajuste es 0. Un partido terminado no suma nada.
- **Rangos 68 % y 90 % medidos por minuto y diferencia (`rangeTable`):** para cada minuto de juego (0–47) y cada tramo de |diferencia| (0–3, 4–6, 7–10, 11+), el semiancho es el cuantil 68.3 % o 90 % del error real. Las celdas con pocos partidos se acercan al valor del minuto, y los minutos vecinos se suavizan. Sustituye a `σ = √(a²·rem/48 + b²)` con multiplicadores fijos, que acertaba en promedio pero no por tramos: cubría el 63–66 % en Q1–Q2 y el 75–80 % en los últimos 6 min, para un rango que promete el 68 %. También sustituye a la "σ condicional" (×1.30 a ojo en finales igualados), porque ahora el efecto de la diferencia se mide.
- **P(Over línea):** `1 − Φ((línea − proyección) / σ)`, con `σ = semiancho 68 % × 0.99` (escala ajustada por Brier). Vale para la línea previa y para la línea en vivo.
- **En prórroga** se usa la fila del minuto equivalente (48 − minutos que quedan).
- **Sin línea:** se usa la media de liga (229.6 en las dos temporadas).

**Validación** (ajuste antes del 15-feb-2026, prueba después; error típico RMSE en puntos):

| Momento | Lineal (original) | Mezcla K=12 (1.ª versión) | **Actual** |
|---|---|---|---|
| Min 12 | 28.1 | 19.2 | **15.8** |
| Descanso | 18.6 | 16.2 | **13.9** |
| Min 47 | 5.7 | 5.7 | **4.8** |

- **Cobertura real por tramo (dic-2026), rango 68 % / 90 %**, con la tabla ajustada con toda 2025-26 y validada en los 435 partidos de 2026-27:

  | Tramo | Fórmula anterior | **Tabla medida** |
  |---|---|---|
  | Antes del partido | 65.5 / 90.3 % | 72.6 / 92.9 % |
  | Q1 | 65.4 / 89.7 % | 70.6 / 91.4 % |
  | Q2 | 63.3 / 89.7 % | 66.3 / 91.5 % |
  | Q3 | 67.6 / 90.3 % | 71.1 / 91.2 % |
  | Q4, primera mitad | 71.0 / 92.3 % | 69.7 / 90.8 % |
  | Últimos 6 min | 74.9 / 92.6 % | **65.9 / 88.7 %** |
  | Todo | 67.3 / 90.5 % | 69.0 / 91.0 % |

  Antes del partido sobra algo de anchura porque en 2026-27 la línea se desvía menos (σ 17.7 frente a 18.7). La tabla publicada ya incluye esta temporada.
- **P(Over):** Brier 0.172 en 2026-27 (0.25 = moneda al aire), y lo predicho y lo ocurrido difieren de media 1.9 puntos porcentuales.
- El total final se desvía de la línea en ±18.7 puntos (desviación típica) en 2025-26 y en ±17.7 en 2026-27.

### 4.4 Proyección por cuarto y por mitad
- **Cuarto terminado:** resultado real.
- **Cuarto en curso:** lo anotado + la distribución empírica de los puntos que se anotan en el tiempo que le queda al cuarto.
- **Cuarto por jugar:** la distribución de un cuarto completo.
- **Distribuciones** (`js/quarter-dist.js`): histogramas por tiempo restante, en pasos de 10 s interpolados, para el total, un equipo y la diferencia. Q1–Q3 van juntos y el Q4 aparte. Medidas con 1.228 partidos.
- **Contexto del partido:** desplazamiento por la línea, `(línea − 231.2)·rem/2880`, y por el spread, `−spread·rem/2880`, repartido entre los equipos. El 231.2 es la media de los partidos con que se construyeron las distribuciones; va guardado en `js/quarter-dist.js` (`leagueAvgTotal`) para que no cambie al recalibrar el total con otra temporada, cosa que habría inflado cada cuarto en ~0.4 pts.
- **Mitades:** convolución de sus cuartos. No incluyen prórrogas, así que la suma de los cuartos puede quedar 1–3 pts por debajo de la proyección del total.
- **Rango del 80 %:** percentiles 12–88 en los cuartos y 10–90 en las mitades. En el Q4, el 10–90 cubría el 83.2 % (2025-26) y el 84.9 % (2026-27); con 12–88 cubre el 78.3 % y el 82.0 %.

**Validación** (410 partidos de prueba, proyectando antes del partido, en el descanso y a mitad del Q3):
- sesgo entre −0.1 y +1.3 pts;
- error medio 6.5–7.5 pts por cuarto, 9–10.5 por mitad y 3.4–4.8 por equipo y cuarto;
- el rango del 80 % contuvo el resultado **entre el 79 % y el 83 %** de las veces.

### 4.5 Calculadora de mercados de cuarto
- **Mercados:** total del cuarto, total de cada equipo y hándicap del local. Se aplica al cuarto en curso; en una pausa, al siguiente.
- **Entrada:** línea y dos cuotas decimales, tal como se ven en la casa.
- **Salida para cada lado:** probabilidad del modelo, cuota justa (1/p), probabilidad implícita de la casa sin margen, margen de la casa y **valor esperado** (`p·cuota + p_empate − 1`).
- **Validación:** 147.600 predicciones; lo predicho y lo ocurrido difieren ≤ 1.3 pts. Usar la línea y el spread mejora el Brier: total 0.178 → 0.175, equipo 0.219 → 0.215, hándicap 0.199 → 0.195.
- **Aviso en pantalla:** el modelo no conoce alineaciones, lesiones ni faltas. Con mucho tiempo por jugar, un valor alto suele indicar información que el modelo no tiene, y la cuota tiene que ser del mismo momento que el marcador.

### 4.5b Hándicap del partido completo (panel "Hándicap")
- **Qué muestra:** una sola fila, la línea .5 más pareja (la más cercana al 50 % para los dos equipos), con P(cubrir) y cuota justa `(1 − p_devolución)/p` de cada lado. Debajo, una comparación con una línea y dos cuotas de la casa: probabilidad del modelo, probabilidad de la casa sin margen y valor esperado. Se ve antes del partido y en vivo.
- **Modelo** (`handicapProb`, `handicapLadder` en metrics.js): margen final ~ N(mean, σ(línea)), con el `mean` de 4.6.
  - `σ(línea) = σ_medida · (1 + (coverScale − 1)·máx(0, 1 − |línea − spread|/8))`.
  - En la línea del spread coincide con P(cubrir) de la franja.
  - A 8 pts o más de esa línea se usa la σ medida (`marginQ80`).
  - Mezclar σ (no probabilidades) mantiene P monótona: la mezcla de probabilidades daba 1.472–20.321 inversiones en el barrido de líneas.
- **Líneas enteras:** corrección de continuidad (±0.5) y devolución. **|línea| ≤ 0.5** = ganar el partido (sin empates), con la σ de la línea 0.
- **Por qué no una sola σ:**
  - Con × 1.24 en todas las líneas, el error de calibración (ECE) era 3.2 % global y 6.3 % a > 12 pts del spread, por demasiado prudente.
  - Con la σ medida en todas, 2.6–3.0 % junto al spread.
  - La distribución del error estandarizado es casi normal (P(Z ≤ −1.28) = 0.106, P(Z ≤ 1) = 0.844), así que una tabla empírica no mejoraba.
- **Validación (27-dic-2026):** 1,18 M de pares estado-línea; ECE global 0.7 % y 0.8–0.9 % a ≤ 3 pts del spread. Prueba de aceptación 3b: 1.4 % (2025-26 desde febrero) y 0.7 % (2026-27); a ≥ 8 pts del spread, 1.6 % y 1.7 %.
- **Las líneas ±0.5 frente a la franja:** la franja usa kWin/pScale, afinados para la victoria (log-loss 0.347 frente a 0.360 en 2025-26 desde febrero), así que puede diferir unos puntos. No se iguala porque rompería la monotonía de la escalera.

### 4.6 Probabilidad de victoria y margen final
```
margen final del local = margen actual + k·(−spread)·(rem/48) + ε,   ε ~ N(0, √(a²·rem/48 + b²))
```
(spread de ESPN: negativo = local favorito)

- **Parámetros** (`js/winprob-cal.js`, 1.662 partidos de las dos temporadas): k, a y b del margen; kWin y σ × pScale para quién gana, ajustados por log-loss porque la σ del margen se infla con las palizas.
- **Rango del 80 % del margen medido por minuto (`marginQ80`):** cuantil 80 % del error real en cada minuto. Con la fórmula, el rango cubría el 77–79 % a mitad de partido y el 88 % en los últimos 6 min. Ahora cubre el 79–82 % en todos los tramos de las dos temporadas.
- **Cubrir el spread:** usa el modelo del margen, con σ × 1.25 (`coverScale`, ajustada por log-loss) porque las colas son más largas que las de una normal. Sin esa escala, en 2026-27 la app decía 75–85 % y ocurría el 63–74 %. Con kWin el favorito salía cubriendo un 55 % antes del partido, y en 2025-26 los favoritos **cubrieron el 49.3 %**.
- **Con el reloj a 0 y empate** se mantiene la incertidumbre de la prórroga (σ = b): el rango no colapsa.
- **Referencia:** junto a la nuestra se muestra la probabilidad que publica ESPN.
- **Validación (dic-2026):**
  - Brier de quién gana: 0.110 con spread frente a 0.147 sin él (2025-26 desde febrero), y 0.155 frente a 0.172 en 2026-27.
  - Error de calibración medio: 3.1 % y 2.4 %.
  - Lo que queda de error en P(cubrir), 4.9 % y 3.2 %, se debe sobre todo a que el local cubrió el 55 % en un tramo y el 46 % en el otro, algo que no se puede predecir.
- ⚠️ **Deriva de temporada:** desde febrero los favoritos ganaron el 77 % (frente al 65 % antes) y los spreads fueron mayores (8.4 frente a 6.6). El modelo final se ajustó con la temporada completa y conviene **recalibrar cada mes**.

### 4.7 Línea en vivo
- Línea en vivo de DraftKings desde la API core (hasta ~2 min de retraso). Se muestra junto a nuestra proyección y la P(Over) para esa línea. La proyección sigue usando la línea previa, que es con la que se calibró.
- ESPN no guarda el historial de la línea en vivo, así que se graba con el registrador. En el gráfico solo se dibuja donde de verdad se observó.
- **Evaluación (23-dic-2026, 159 partidos de 2026-27):** no se incorpora. Validando con los partidos posteriores al 10-dic, el error típico (RMSE) del total fue: Q1 15.3 nuestra / 15.4 línea en vivo; Q2 13.6 / 14.0; Q3 11.0 / 10.6; Q4 6.8 / 7.3; global 11.7 / 11.8. Con bootstrap por partido, la ventaja de la nuestra es significativa en el Q4 (IC 90 % −1.05 a −0.52) y en el global (−0.48 a −0.03). La mezcla óptima no mejora de forma fiable (+0.03 fuera de muestra, intervalo que incluye el cero). Esta temporada los rangos cubrieron el 68.8 % (68 %) y el 91.9 % (90 %), con sesgo de +0.9 pts: no hace falta recalibrar. Repetir al final de la temporada regular.

### 4.8 Clasificación y contraste
- **Tabla:** por conferencia, con G, P, %, partidos detrás, local, visita, últimos 10, racha, PF, PC y ±. Zonas: 1–6 playoffs y 7–10 play-in.
- **Contraste automático:** se recalcula la tabla con cada resultado final de temporada regular y se compara equipo por equipo. Marcas: ✓ coincide, ≈ diferencia menor de puntos (±2), ✗ revisar. Los días cerrados se guardan en caché en el navegador.
- **Reglas oficiales aplicadas,** descubiertas al contrastar la temporada 2025-26:
  - la **final de la Copa NBA no cuenta** (tipo de competición "CC");
  - **campo neutral** (`neutralSite`): cuenta en G-P, pero no como local ni como visitante.
- **Resultado 2025-26:** 1.234 partidos, **30/30 equipos idénticos** en G-P, local, visita, últimos 10 y racha. Quedan 4 diferencias de 1 punto por correcciones de marcador.
- **Limitación:** es un contraste de consistencia dentro de ESPN. Para una comprobación externa hay enlaces a Google, NBA.com y ESPN.

### 4.9 Rendimiento del modelo y señales
- **Modelo frente al resultado** (`data/performance.js`): para cada partido terminado se rehacen la proyección, el rango y la probabilidad de victoria en el **descanso, al final del Q3 y a mitad del Q4**, más la proyección de cada cuarto al empezar. Se compara con el final y con la línea en vivo grabada.
  - **Datos actuales (298 partidos, 20-oct → 30-nov-2026; la temporada empezó el 20-oct):** `node tools/build-performance.js 2026-10-20 2026-11-30`. Es incremental: solo pide partidos nuevos o grabados en vivo (`--all` recalcula todos). El script acepta un rango de fechas `[desde] [hasta]` para cubrir toda la temporada en una sola ejecución; sin rango, solo procesa los partidos grabados en vivo.
  - **Cifras de referencia (39 partidos iniciales, 21-oct → 15-nov-2026):**
    - error medio al descanso: 11.4 pts;
    - error fin Q3: 7.2 pts;
    - dentro del rango 68 %: 65.4 %;
    - cuartos en rango 80 %: 80.1 %.
- **Señales registradas:** el botón *Registrar señal* de la calculadora guarda la cuota del momento. Al terminar el cuarto se liquida sola (`M.settleSignal`) y apunta el resultado, el lado con valor y el beneficio a 1 unidad, sin dinero real. Se guardan en el navegador.

### 4.10 Desglose estadístico en vivo (panel "Estadísticas en vivo")

Nuevas métricas implementadas en `js/metrics.js` y mostradas en el tablero de cada partido en vivo.

#### Z-score del ritmo (`paceZScore`)
```
z = (pts_observados − esperados) / σ_obs
esperados = (línea/48) · minutos jugados
σ_obs² = c²·x + d²·x²,  x = minutos/48,  c = 15.88, d = 6.96   (paceSigma, medido)
p-valor = 2·(1 − Φ(|z|))   [bilateral]
```
Indica si lo anotado se aparta de lo esperado por la línea. El término x² recoge lo que la línea se equivoca en todo el partido. Antes se usaba `σ = a·√x`: los z salían con desviación típica 0.87–0.95 en lugar de 1, y |z| ≥ 2 aparecía en el 1–3 % de los partidos en vez del ≈ 5 %. Ahora la desviación típica es 0.95–1.02. **Es solo informativo:** un ritmo anómalo no anticipa lo que queda, así que no cambia la proyección.

#### Racha activa (`scoreRunStats`, `currentRun`)
Recorre la jugada a jugada hacia atrás desde el momento actual hasta la última canasta del rival, y cuenta cuántos puntos seguidos lleva el otro equipo. El p-valor es la **frecuencia real** de una racha así o mayor en un momento cualquiera de un partido NBA (`runTail`, medido cada 30 s en 1.663 partidos). Por ejemplo: ≥ 8 pts se da en el 5.7 % de los momentos, ≥ 10 en el 2.3 % y ≥ 12 en el 0.9 %. Se marca "poco habitual" desde 9 pts (menos del 5 %).

El modelo anterior era un p-valor de Poisson sobre los puntos, y estaba mal planteado por dos razones: los puntos llegan de 2 en 2 y de 3 en 3, no uno a uno, y se aplicaba a la racha ya elegida por ser la actual. Marcaba "significativa" el **25 %** de los minutos; ahora lo hace el 3.5–3.8 %. `poissonCdf` queda solo como respaldo si falta la calibración.

#### Funciones retiradas de la app (siguen en `metrics.js` como referencia)
- `bayesPosteriorRate` / `projectTotal({ bayesian: true })`: ver 4.3. Tenía más error que el modelo publicado.
- `conditionalSigma`: sustituida por los rangos medidos según la diferencia en el marcador.

### 4.11 Variables probadas y descartadas
Probadas sobre la proyección del total en los partidos de validación. Ninguna mejoró el error:

| Variable | Cambio en el RMSE |
|---|---|
| Spread previo | +0.03 (empeora) |
| Diferencia actual en el marcador | +0.01 |
| Diferencia frente a la esperada por el spread | +0.01 |
| Ritmo de los últimos 6 min | −0.02 (ruido) |
| Ritmo acumulado del partido | −0.005 (ruido) |

Ni en partidos de ritmo extremo (±15 % frente a la línea) el ritmo en vivo pesó más de un 5–12 %. DEN–OKC (180 pts con línea 236.5; 3 desviaciones típicas por debajo, 2 casos de 1.231 en la temporada anterior) es un caso extremo que este modelo no puede anticipar.

---

## 5. Parámetros calibrados vigentes

| Archivo | Generado | Partidos | Contenido |
|---|---|---|---|
| `js/calibration.js` | 2026-10-23 | 1.228 (2025-10-21 → 2026-04-13) | total medio 231.2 · peso ritmo en vivo: ninguno · σ a = 17.65, b = 5.68 · rangos q68 0.895, q90 1.546, P(Over) 0.89 · tabla de ajuste final |
| `js/quarter-dist.js` | 2026-10-23 | 1.228 | histogramas por tiempo restante (paso 10 s), grupos Q1–Q3 y Q4 |
| `js/winprob-cal.js` | 2026-10-24 | 1.227 | k 0.9539 · a 13.957 · b 3.688 · kWin 1.55 · pScale 1.25 |
| `js/metrics.js` (fijos) | — | — | % de liga para xPts (54/36/78) · ventana reciente 6 min · actualización 5 s / 30 s / 5 min · nuevas: paceZScore, poissonCdf, scoreRunStats, bayesPosteriorRate, conditionalSigma |

---

## 6. Estructura de archivos

```
index.html                  página (pestañas, cabecera, portada, secciones)
css/styles.css              estilo "claro analítico" + tema oscuro
js/metrics.js               todas las métricas (funciones puras, con pruebas)
js/app.js                   interfaz, carga de datos, tablero, calculadora, preferencias
js/api.js                   conexión con ESPN (directa + proxy de respaldo, tiempo máximo)
js/chart.js                 gráfico en vivo en SVG, sin librerías
js/standings.js             clasificación: lectura, recálculo y contraste (puro)
js/standings-view.js        pestañas y vista de clasificación
js/performance-view.js      pestaña Rendimiento y señales
js/calibration.js           parámetros del total (generado)
js/quarter-dist.js          distribuciones de cuarto (generado)
js/winprob-cal.js           parámetros de probabilidad de victoria (generado)
data/games.jsonl            1.316 partidos 2025-26 (1.235 regular + 81 playoffs)
data/live_snapshots.jsonl   grabaciones de marcador y líneas en vivo
data/live-lines.js          historial de líneas en vivo para el gráfico (generado)
data/performance.js         rendimiento del modelo por partido (generado)
data/logs/record-live.log   registro del grabador
tools/collect.js            descarga de partidos históricos
tools/calibrate.js          calibración del total
tools/build-quarter-dist.js distribuciones de cuarto + validación
tools/calibrate-winprob.js  calibración de probabilidad de victoria
tools/record-live.js        grabador de partidos en vivo
tools/evaluate-live.js      compara nuestra proyección con la línea en vivo
tools/build-performance.js  genera el panel de rendimiento
tools/record-live.ps1       lanzador para el Programador de tareas
tools/install-task.ps1      crea o actualiza la tarea programada
tests/                      70 unitarias + 5 de aceptación (production.test.js)
gemini-code-*.html          referencias de diseño aportadas (no se usan en la app)
```

**Datos históricos (`data/games.jsonl`):**
- líneas O/U de DraftKings (pickcenter) en 979 partidos y de ESPN BET (API core) en 252; 4 sin línea;
- en las calibraciones se excluyen el partido del All-Star y 7 partidos con huecos en la jugada a jugada.

---

## 7. Herramientas y comandos

```bash
# Datos históricos
node tools/collect.js 2025-10-21 2026-06-30      # descarga a data/games.jsonl (reanudable)
node tools/collect.js --backfill-lines            # completa líneas que falten

# Calibración (sin --write: informe con validación; con --write: genera el archivo)
node tools/calibrate.js [--write]                 # total → js/calibration.js
node tools/build-quarter-dist.js [--write]        # cuartos → js/quarter-dist.js
node tools/calibrate-winprob.js [--write]         # victoria → js/winprob-cal.js

# En vivo y rendimiento
node tools/record-live.js                         # grabar la jornada (lo hace la tarea programada)
node tools/record-live.js --export-lines          # regenerar data/live-lines.js
node tools/evaluate-live.js                       # nuestra proyección frente a la línea en vivo
node tools/build-performance.js [desde] [hasta]   # rendimiento por partido → data/performance.js

# Pruebas
node --test tests/metrics.test.js tests/standings.test.js tests/production.test.js   # 79 pruebas
node --test tests/standings.test.js
```

---

## 8. Automatización

- **Tarea de Windows "NBA - Registrar lineas en vivo":** se ejecuta a diario a las 11:00, sin ventana, y se repite cada 30 min hasta las 02:00 por si el proceso muere. Si el PC estaba apagado a esa hora, arranca al encenderlo.
  - Espera a que empiecen los partidos (consulta cada 5 min) y graba marcador, reloj, línea previa y línea en vivo cada minuto. Termina al acabar el último partido.
  - Mientras hay partidos en juego **impide la suspensión del PC** (`SetThreadExecutionState`), lo que no evita la suspensión al cerrar la tapa.
  - Al cerrar la jornada regenera `data/live-lines.js` y `data/performance.js` con todos los partidos desde el inicio de temporada (2026-10-21) hasta el día actual, usando `build-performance.js 2026-10-21 <hoy>`.
  - Registro: `data/logs/record-live.log`.
  - Reinstalar: `powershell -ExecutionPolicy Bypass -File tools\install-task.ps1`. Quitar: `Unregister-ScheduledTask -TaskName "NBA - Registrar lineas en vivo"`.
- **Incidencias conocidas:**
  - **22-oct:** el PC se suspendió en el descanso de DEN–OKC y se perdió la segunda mitad. Se resolvió con el bloqueo de suspensión durante los partidos.
  - **23-oct:** la ejecución de las 11:03 terminó al arrancar (código 0xC000013A, proceso interrumpido) sin escribir en el registro. Lanzada a mano a las 19:32, funcionó y grabó los 6 partidos de la noche. La causa está **sin confirmar**. Conviene revisar el registro los próximos días y, si se repite, comprobar el resultado en el Programador de tareas.

---

## 9. Diseño visual

- **Estilo "claro analítico":** la jerarquía la marcan el tamaño y el peso de las cifras; el color solo se usa cuando significa algo, y siempre lo mismo:

  | Color | Significado |
  |---|---|
  | Verde | en vivo (estado, cuarto en curso) |
  | Rojo / azul | Over / Under |
  | Naranja | la casa (línea en vivo, marca O/U) |
  | Tinta oscura | nuestra proyección |
  | Ámbar / rojo con icono | solo avisos (≈ menor, ✗ revisar); lo correcto no se colorea |

- **Tema oscuro** opcional (botón de sol/luna). Los dos temas se rediseñaron con los mismos criterios.
- **Tipografía Inter**, con cifras alineadas en columna.
- **Accesibilidad:** colores de datos validados con el validador de la guía de visualización (incluido daltonismo); contraste de texto ≥ 4.5:1 en ambos temas; navegación por teclado en pestañas y gráfico; tabla de datos alternativa al gráfico; movimiento reducido respetado.
- **Portada:** banda oscura con foto, titular y cifras clave de la calibración.

---

## 10. Limitaciones conocidas

1. **Dependencia de una API interna de ESPN:** puede cambiar sin aviso y lleva unos 25–60 s de retraso respecto a la TV.
2. **La línea O/U es la de antes del partido** (DraftKings); la línea en vivo llega con hasta ~2 min de retraso.
3. **El modelo no conoce** alineaciones, lesiones, expulsiones, faltas acumuladas ni posesión.
4. **Deriva durante la temporada:** a final de temporada los favoritos rinden por encima de lo previsto. Hay que recalibrar.
5. **Muestras pequeñas** en el panel de rendimiento (17 partidos) y en la evaluación de la línea en vivo (2 partidos).
6. **Las preferencias y las señales se guardan en el navegador:** no se sincronizan entre equipos.
7. **La casa cobra un margen** (~5–9 % en vivo). Un modelo bien calibrado no garantiza ganar a largo plazo.

---

## 11. Mantenimiento recomendado

| Cuándo | Qué hacer |
|---|---|
| Cada día de partidos | Revisar `data/logs/record-live.log` (confirmar que la tarea grabó) |
| Con ~30 partidos grabados | Pestaña Rendimiento + `node tools/evaluate-live.js`: decidir si se incorpora la línea en vivo |
| Cada mes de temporada | `collect.js` con las fechas nuevas → `calibrate.js --write`, `build-quarter-dist.js --write`, `calibrate-winprob.js --write` → pasar las pruebas |
| Antes de cada temporada | Revisar que los endpoints de ESPN sigan respondiendo igual |

---

## 12. Pendientes e ideas para retomar

1. **Lesiones y bajas** en las tarjetas "Por jugar" (el summary de ESPN ya trae `injuries`). Una baja importante mueve el total 3–5 pts.
2. **Movimiento de línea y alertas:** apertura frente a la línea actual (la API core las trae) y avisos del navegador configurables (por ejemplo, proyección − línea en vivo > 6 pts, o valor > 5 % con < 3 min).
3. **Posesión, faltas y bonus** en el tramo final de cada cuarto (en la jugada a jugada), validados como el resto.
4. ~~**Incorporar la línea en vivo**~~ evaluado el 23-dic-2026 con 159 partidos: no mejora la proyección (ver la sección de línea en vivo). Repetir al final de la temporada.
5. **The Odds API:** rellenaría la calculadora con cuotas reales del mismo instante y permitiría evaluar las señales con el histórico de cuotas de cuarto (plan de 30 USD/mes).
6. **Versión instalable para móvil (PWA)** y menos datos por consulta.

---

## 13. Historial de decisiones clave

| Fecha | Decisión o hallazgo |
|---|---|
| 22-oct | Análisis del dashboard original: errores de reloj (descanso y último minuto), colores ganador/perdedor invertidos y riesgo de inyección de HTML. Proyecto rehecho en módulos. |
| 22-oct | Calibración con la temporada 2025-26: el ritmo en vivo no predice → proyección al ritmo de la línea + ajuste final; rangos calibrados con errores reales. |
| 22-oct | Spread, margen y racha probados y descartados para la proyección del total. |
| 22-oct | Calculadora de cuarto con distribuciones empíricas; añadir el contexto de línea y spread mejora la validación. |
| 23-oct | Reloj atascado de ESPN y PC suspendido detectados al analizar los partidos de la noche anterior; ambos corregidos. |
| 23-oct | Gráfico en vivo; clasificación con contraste automático (reglas de Copa NBA y campo neutral). |
| 23-oct | Mediciones de latencia: el marcador se consulta cada 5 s; la jugada a jugada y la línea van en segundo plano. |
| 23-oct | Rediseño a estilo claro analítico, pestañas por estado del partido, tablero en una pantalla, paneles contraíbles. |
| 23-oct | Probabilidad de victoria (Brier 0.106) y pestaña Rendimiento con registro de señales. |
| 20-nov | Panel Rendimiento ampliado a 226 partidos (21-oct → 20-nov-2026) con rango de fechas en build-performance.js. |
| 20-nov | H1/H2 en "Pts/min por periodo": proyección con etiqueta "proy." cuando la mitad solo tiene un cuarto de datos; dato real cuando los dos cuartos tienen datos. |
| 30-nov | Registrador sin grabar desde el 15-nov: pedía `/scoreboard` sin fecha (a las 11:00 ESPN aún daba la jornada anterior) y el proceso moría mientras esperaba. Ahora pide la jornada por fecha, la tarea se relanza cada 30 min y build-performance es incremental (antes superaba los 5 min). |
| 23-dic | Dos registradores a la vez el 21 y el 22-dic (511 instantáneas duplicadas, ya eliminadas): un proceso que no terminaba su jornada pasaba a la siguiente. Ahora hay candado de instancia única y cada proceso graba una sola jornada. |
| 23-dic | Evaluada la línea en vivo con 159 partidos: nuestra proyección es mejor (sobre todo en el Q4) y mezclarlas no aporta. Rangos bien calibrados esta temporada (68.8 % / 91.9 %). |
| 24-dic | Auditoría estadística con 845 partidos de validación. Se retira el modo bayesiano (más error) y la σ condicional. Rangos del total y del margen medidos por minuto y diferencia, racha con frecuencia real (antes Poisson: 25 % de falsos avisos), σ medida para el z-score, P(cubrir) con escala de colas, porcentajes de xPts actualizados, Q4 con percentiles 12–88, mitad del panel Pts/min con la distribución calibrada y referencia propia en quarter-dist. Nuevo data/games-2026-27.jsonl y 5 pruebas de aceptación. |
| 27-dic | Panel Hándicap con líneas alternativas del partido completo y comparación de cuotas. σ mezclada entre la de "cubre" (en el spread) y la medida (a ≥ 8 pts): ECE 0.7 % en 1,18 M de pares, frente a 3.2 % con la σ inflada en todas las líneas. Prueba de aceptación 3b. |
| 29-dic | Datos grabados en la nube: Worker de Cloudflare con KV (`cloudflare/worker.js`). El registrador sube la línea en vivo cada minuto y Rendimiento al cerrar la jornada (`tools/cloud-sync.js`); la página los lee con `js/remote.js` en cualquier dispositivo, sin commits. Lectura pública, escritura con token secreto. Se descartaron los commits automáticos, Supabase (cuota de la organización agotada) y S3 (una SCP de la organización de AWS prohíbe crear buckets). Vista móvil corregida (320–640 px). |
