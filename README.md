# Acceso Remoto · MVP v0.1

Plataforma de acceso remoto multiempresa con planes por número de equipos.

```
acceso-remoto/
├── server/   API multiempresa + señalización WebRTC + consola web (Node.js)
└── agent/    Agente que se instala en el equipo a controlar (Electron, Windows)
```

## Qué hace hoy

- Registro de negocios (empresa + administrador) e ingreso a la consola web.
- **Planes**: Básico (1 equipo), Negocio (5) y Multisede (20). El límite se valida en el servidor.
- Agregar equipo: la consola genera un **código de instalación** de un solo uso (30 min) y el agente lo usa para vincularse.
- Cada equipo tiene un **ID de 9 dígitos** y una **clave de acceso** propia.
- Control remoto desde el navegador: video de la pantalla + mouse, teclado y rueda.
- Seguridad:
  - Las claves se guardan con hash scrypt.
  - Bloqueo de 5 minutos tras 5 claves erradas.
  - Cada empresa solo ve y controla sus propios equipos.
  - Aprobación local opcional (alguien en el equipo acepta o rechaza).
  - Aviso rojo visible durante la sesión, con botón Terminar.
  - El token del agente se guarda cifrado con DPAPI.
- Auditoría de eventos e historial de sesiones (en los planes Negocio y Multisede).

## 1. Servidor (gratis y siempre encendido)

Arquitectura sin costo:

| Pieza | Servicio gratuito | Para qué |
|---|---|---|
| Servidor | Render (plan Free) | API, consola web y señalización |
| Base de datos | Postgres (Supabase o Neon, plan Free) | Empresas, equipos, sesiones |
| Mantener despierto | UptimeRobot (plan Free) | Llama a `/health` cada 5 min |

Cómo se evita que se apague:

- Render apaga el plan gratis tras 15 min sin tráfico. UptimeRobot consulta `/health` cada 5 minutos.
- Además, la app y el visor envían un latido (`ping`) cada 4 minutos.
- `/health` hace una consulta a la base, así la base también registra actividad.
- Si Render reinicia el servidor, la app se reconecta sola. Los datos no se pierden porque están en Postgres.

Variables de entorno (Render las pide al crear el servicio con `render.yaml`):

| Variable | Valor |
|---|---|
| `DATABASE_URL` | Cadena de conexión de Postgres (en Supabase: *Session pooler*) |
| `JWT_SECRET` | Render la genera sola |
| `TURN_URL`, `TURN_USER`, `TURN_PASS` | Opcional, para redes muy cerradas |
| `DEMO_PLAN_SWITCH=false` | Desactiva el cambio de plan gratis (cuando haya pasarela) |

Para desarrollo local con un Postgres propio:

```bash
cd server
npm install
set DATABASE_URL=postgres://usuario:clave@localhost:5432/acceso
set DATABASE_SSL=false
npm start
```

Para las pruebas automáticas: `TEST_DATABASE_URL=... npm test` (borra y recrea esa base).

## 2. Instalar el agente en el equipo a controlar

```bash
cd agent
npm install
npm start          # modo desarrollo
npm run dist       # crea el instalador .exe en agent/dist/
```

En el agente, completa estos datos:

- **Dirección del servidor**
- **Código de instalación**
- **Nombre del equipo**
- **Clave de acceso**

Desde ese momento el agente queda en la bandeja del sistema y arranca con Windows.

## 3. Conectarse

En la consola, el equipo aparece **En línea**. Pulsa **Conectar** e ingresa la clave de acceso.

## Limitaciones conocidas (siguiente fase)

- **Windows sin permisos de administrador**: el agente no controla las ventanas de UAC ni la pantalla de inicio de sesión. Para eso hace falta un servicio de Windows.
- **Solo la pantalla principal**: todavía no se puede elegir monitor.
- **Teclado**: se envían las teclas físicas, así que ambos equipos deben usar la misma distribución de teclado (por ejemplo, Español Latinoamérica).
- **Pendiente de implementar**:
  - Varios usuarios por empresa.
  - Transferencia de archivos.
  - Portapapeles compartido.
  - Pasarela de pago (Culqi, Niubiz o Mercado Pago) con webhooks.
  - Facturación electrónica.
- **Producción**:
  - Redis para tener varios servidores de señalización.
  - Servidor TURN propio para redes muy cerradas.
  - Firma de código del instalador para que los antivirus no lo bloqueen.
