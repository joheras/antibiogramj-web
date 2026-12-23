# Exportación a WHONET

`frontend/src/whonet.ts` crea el archivo en el navegador, en las dos versiones. Botón **Export to WHONET…** del experimento.

- **Formato:** texto separado por tabuladores, codificación Windows-1252, fechas `AAAA-MM-DD`, una fila por antibiograma.
  Se importa con BacLink ("Text, delimited").
- **Campos:** `STRAIN`, `SPEC_NUM` (muestra), `SPEC_DATE`, `SPEC_TYPE`, `SPEC_NAME`, `ORGANISM`, `ORG_NAME`, `DATE_DATA`,
  `BETA_LACT`, `ESBL`, `INDUC_CLI` y una columna por disco. `STRAIN`, `SPEC_NAME` y `ORG_NAME` son nuestros; el resto son
  nombres de WHONET.
- **Columna de un disco:** código, guía (`E` EUCAST, `N` CLSI), `D` y carga: `CTX_ED5`, `AMC_ED20`, `SXT_ED1_2`. En
  *Enterococcus*, la gentamicina 30 y la estreptomicina 300 son `GEH` y `STH` (alto nivel).
- **Carga impresa:** un disco "CTX 30" se interpreta con los cortes de CTX 5, pero se exporta como `CTX_ED30`. El lector la
  guarda en `printed_content` desde diciembre de 2026; en las placas anteriores no consta y la app avisa.
- **Diámetro:** en milímetros enteros, con el mismo redondeo que la interpretación; 6 si no hay halo. No se exporta S/I/R.
- **Lecturas repetidas:** la última placa y, dentro de ella, el halo menor.

## Origen de los códigos

`frontend/src/whonetCodes.json` sale de las tablas públicas de WHONET
([AMRIE](https://github.com/WHONET-Development/AMRIE), `AMRIE.Library/Resources`), leídas el 23-12-2026.

Los códigos de muestra salen de su archivo de ejemplo, que trae los códigos sin su nombre; la correspondencia (`ur`, `bl`, `wd`...)
es nuestra. No hemos encontrado la lista oficial, así que líquido cefalorraquídeo, heces, otros líquidos y catéter van sin
código, solo con el nombre, y se eligen en BacLink.

## Sin comprobar

No se ha importado ningún archivo en WHONET ni en BacLink (solo funcionan en Windows).
