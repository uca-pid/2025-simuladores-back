# Probar SEB en macOS sin una Mac

Guía para probar Examline con Safe Exam Browser (SEB) para macOS cuando no hay
una Mac a mano. Surgió del issue #84: SEB para macOS e iOS con el WebView
moderno no manda el header `X-SafeExamBrowser-ConfigKeyHash`, así que el back
valida el hash que expone la API JS de SEB (`SafeExamBrowser.security.configKey`).

La licencia de Apple solo permite virtualizar macOS en hardware de Apple. La VM
en Windows o Linux es solo para pruebas internas puntuales.

## VM de macOS en Windows (WSL2 + Docker-OSX)

### Requisitos

- Windows 11 con WSL2 (Ubuntu) y virtualización activada en el BIOS.
- 16 GB de RAM como mínimo (la VM se lleva unos 8).
- Unos 60 GB libres en disco.
- 2 a 3 horas para la primera instalación.

La VM no tiene placa de video: macOS dibuja todo con el procesador y la pantalla
titila. Eso es solo de la imagen; la página, la red y SEB funcionan igual por
debajo.

### 1. Preparar WSL

Creá `C:\Users\<usuario>\.wslconfig`:

```ini
[wsl2]
nestedVirtualization=true
memory=10GB
```

Después `wsl --shutdown` y volvé a abrir Ubuntu. Verificá que exista `/dev/kvm`.

Instalá Docker dentro de Ubuntu (no Docker Desktop):

```bash
sudo apt update && sudo apt install -y docker.io
sudo usermod -aG docker $USER   # cerrá y volvé a abrir la terminal
```

Si tenés Docker Desktop, desactivá su integración con WSL (Settings → Resources
→ WSL integration), si no se pisan.

### 2. Crear la VM

```bash
docker run -it --name macos --device /dev/kvm -p 50922:10022 \
  -v /tmp/.X11-unix:/tmp/.X11-unix -e DISPLAY=:0 \
  -e SHORTNAME=ventura -e RAM=6 \
  -e MASTER_PLIST_URL='https://raw.githubusercontent.com/sickcodes/osx-serial-generator/master/config-custom.plist' \
  sickcodes/docker-osx:latest
```

- La imagen es `:latest` con `SHORTNAME=ventura`; la etiqueta `:ventura` no existe.
- Con más recursos podés subir `RAM` y agregar `-e CORES=6 -e SMP=6`.
- La terminal queda tomada por la VM: si la cerrás, se apaga.

En el instalador:

1. **Disk Utility** → borrá el disco grande (`QEMU HARDDISK`, unos 270 GB) con
   formato APFS y nombre `Macintosh HD`. No toques el de unos 400 MB: es el
   arranque (OpenCore).
2. **Reinstall macOS** sobre `Macintosh HD`. Tarda entre 1 y 2 horas y se
   reinicia varias veces; si aparece el menú de arranque, elegí el instalador o
   `Macintosh HD`.
3. Configuración inicial: sin Apple ID ("Set Up Later"), sin FileVault, y un
   usuario con una contraseña que te acuerdes.

Para prenderla otro día: `docker start -ai macos`. Para apagarla, desde macOS
( → Shut Down), no cerrando la ventana de QEMU.

### 3. Activar SIP

Docker-OSX deja SIP desactivado y SEB se niega a correr así ("SEB is Locked!
System Integrity Protection (SIP) is disabled"). Desde macOS no se puede
cambiar (`nvram` da "not permitted"), hay que hacerlo desde recuperación:

1. Reiniciá y en el menú de arranque elegí **macOS Base System**.
2. Menú **Utilities → Terminal** y corré `csrutil enable`.
3. Reiniciá en `Macintosh HD` y verificá con `csrutil status` que diga `enabled`.

Si algo sale mal, en el menú de arranque está **Reset NVRAM**.

### 4. Instalar SEB

Bajá el `.dmg` de
[github.com/SafeExamBrowser/seb-mac/releases](https://github.com/SafeExamBrowser/seb-mac/releases)
y arrastrá Safe Exam Browser a Applications. Las páginas pesadas cargan muy
lento en la VM: si tarda, bajalo en Windows y pasalo por la red (por ejemplo
con `python -m http.server` en la carpeta del `.dmg`).

La primera vez que abrís un examen, SEB pide:

- **Full Disk Access**: System Settings → Privacy & Security → Full Disk Access
  → activar Safe Exam Browser.
- **Location Services**: se puede saltear (Skip); solo sirve para mostrar redes Wi-Fi.

### 5. Conectar con Examline local

La VM llega a la PC por la IP de Windows en la red local (`ipconfig`, la del
Wi-Fi o Ethernet), no por `localhost`.

- Back: `BACKEND_URL=http://<ip>:4000` y `FRONTEND_URL=http://<ip>:3000`.
- Front: `REACT_APP_BACKEND_URL=http://<ip>:4000`.

Probá primero que Safari en la VM abra `http://<ip>:3000`.

Cambios **solo para la prueba, no se commitean**, en
`examline/src/services/sebConfig.service.ts`:

- `allowVirtualMachine` en `<true />`, si no SEB no arranca en la VM.
- `sendBrowserExamKey` en `<false />` si querés forzar el camino sin header
  (en macOS moderno no se manda igual, pero así podés comparar con Windows).

## Por qué fallaba en macOS (#84)

El `.seb` tenía `URLFilterEnable` (la clave real de SEB) y además
`urlFilterEnable`, que SEB no usa. Para el Config Key, SEB ordena las claves
sin distinguir mayúsculas; con esas dos empatadas, SEB para Windows y el back
las ordenaban de una forma y SEB para macOS de la otra, y el hash daba distinto.
Se sacó la clave de más y hay un test que verifica que el `.seb` generado no
tenga claves repetidas con distinta mayúscula.

Para encontrarlo sirvió armar `.seb` mínimos que abren una página que muestra
`SafeExamBrowser.security.configKey` y comparar contra
`sha256(url + configKeyFromSEBXml(xml))`, partiendo el `.seb` en mitades hasta
dar con la diferencia.

## Limpiar

```bash
docker rm -f macos
docker rmi sickcodes/docker-osx:latest
```

Después, para que Windows recupere el espacio del disco de WSL, en PowerShell
como administrador:

```powershell
wsl --shutdown
Optimize-VHD -Path "<ruta al ext4.vhdx de Ubuntu>" -Mode Full
```

(`Optimize-VHD` necesita Hyper-V; si no lo tenés, `diskpart` con
`compact vdisk` hace lo mismo.)
