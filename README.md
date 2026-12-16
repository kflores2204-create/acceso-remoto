# Acceso Remoto

Plataforma de acceso remoto para negocios, al estilo AnyDesk, con planes por número de equipos.

```
acceso-remoto/
├── server/    API multiempresa, señalización WebRTC y consola web (Node.js + Postgres)
├── app/       App de escritorio: controlar y ser controlado (Electron)
├── render.yaml                      Despliegue gratuito del servidor en Render
└── .github/workflows/build-app.yml  Construye el instalador de Windows en GitHub
```

## Cómo funciona

- **Cuenta de negocio**: se crea en la consola web y empieza en el plan Básico.
- **Planes**:

  | Plan | Equipos | Archivos | Historial |
  |---|---|---|---|
  | Básico | 1 | No | No |
  | Negocio | 5 | Sí | Sí |
  | Multisede | 20 | Sí | Sí |

  El servidor hace cumplir los límites.
- **App**: se ingresa con la cuenta. Tiene dos lados:
  - **Este equipo**: lo activas y recibe un ID de 9 dígitos con su clave. Queda en la bandeja y arranca con Windows.
  - **Conectar a otro equipo**: escribes el ID y la clave, y se abre una ventana de control.
- **Durante la sesión**:
  - Pantalla, mouse, teclado y rueda.
  - Portapapeles de texto compartido.
  - Archivos en ambos sentidos: botón o arrastrar. Se guardan en `Descargas\Acceso Remoto`.
- **Seguridad**:
  - Claves con hash scrypt.
  - Bloqueo tras 5 claves erradas.
  - Cada empresa solo ve sus equipos.
  - Aprobación local opcional.
  - Aviso rojo visible durante toda la sesión.
  - Tokens cifrados con DPAPI.
  - Video y archivos viajan cifrados de punto a punto (WebRTC), sin pasar por el servidor.

## Servidor (gratis y siempre encendido)

| Pieza | Servicio gratuito |
|---|---|
| Servidor | Render (plan Free), con `render.yaml` |
| Base de datos | Neon Postgres (plan Free) |
| Mantener despierto | UptimeRobot → `/health` cada 5 min |

La app y los equipos también envían un latido cada 4 minutos. Si Render reinicia, todo se reconecta solo.

Variables en Render:

| Variable | Valor |
|---|---|
| `DATABASE_URL` | Cadena de conexión de Neon |
| `JWT_SECRET` | La genera Render |
| `TURN_URL` / `TURN_USER` / `TURN_PASS` | Opcionales, para redes muy cerradas |

Pruebas: `cd server && TEST_DATABASE_URL=postgres://... npm test` (borra y recrea esa base).

## App de escritorio

**Instalador**: GitHub lo construye solo cada vez que cambia `app/`. Se descarga desde **Releases** del repositorio: `AccesoRemoto-x.y.z-win-x64.exe`.

**Desarrollo**: `cd app && npm install && npm start`.

Raspberry Pi OS 64 (`npm run dist:linux-arm64`) está configurado, pero todavía no se ha probado.

## Pendiente

- Varios monitores.
- Servicio de Windows para controlar las ventanas de UAC y la pantalla de inicio de sesión.
- Android e iOS.
- Pasarela de pago (Culqi / Niubiz / Mercado Pago) y facturación electrónica.
- Firma de código del instalador. Sin ella, Windows SmartScreen muestra un aviso al instalar.
