# Backlog de MediHora

Ideas y pendientes acordados para próximas versiones.

## Pendientes
- **Registro de signos vitales**: presión arterial (sistólica/diastólica y pulso), temperatura y glucosa,
  por persona, con fecha y hora, compartidos con la familia, en gráficas de Progreso y en el reporte PDF.
- **Modo adulto mayor**: botones grandes y voz que lea el recordatorio.
- **Aviso para resurtir** la medicina con opción de pedirla a la farmacia.
- **Cuentas con correo o Google** (necesario antes de cobrar una suscripción).

- **Publicar en Google Play** (en pausa por decisión): ya están listos el paquete AAB (en Releases), el
  aviso de privacidad (`legal/privacidad.html`), la página de borrado (`legal/eliminar-cuenta.html`) y
  «Borrar todos mis datos». Falta: cuenta de desarrollador (25 USD), prueba cerrada (12 personas, 14 días),
  publicar las páginas con GitHub Pages (unir la rama a `main`), ficha de la tienda y formularios.

## En curso
- Cancelar las alarmas de Android cuando otra persona registra la toma, aunque la app esté cerrada
  (Firebase; esperando `google-services.json` y el secreto `FCM_SERVICE_ACCOUNT` en Supabase).
- Escanear receta con IA (falta configurar la clave `ANTHROPIC_API_KEY` en Supabase).

## Hecho recientemente
- Versión web para iPhone con avisos aunque la app esté cerrada, y aviso a la familia cuando alguien registra una toma.
- Tutorial dentro de la app: recorrido de bienvenida (primera vez) y Ajustes → Ayuda y tutorial.
- Avisos repetidos hasta registrar la toma.
- Recordatorios por WhatsApp: se quitaron (Meta exige verificar la empresa).
