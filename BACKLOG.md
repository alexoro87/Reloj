# Backlog de MediHora

Ideas y pendientes acordados para próximas versiones.

## Pendientes
- **Modo adulto mayor**: botones grandes y voz que lea el recordatorio.
- **Aviso para resurtir** la medicina con opción de pedirla a la farmacia.
- **Cuentas con correo o Google** (necesario antes de cobrar una suscripción).

- **Publicar en Google Play** (en pausa por decisión): ya están listos el paquete AAB (en Releases), el
  aviso de privacidad (`legal/privacidad.html`), la página de borrado (`legal/eliminar-cuenta.html`) y
  «Borrar todos mis datos». Falta: cuenta de desarrollador (25 USD), prueba cerrada (12 personas, 14 días),
  publicar las páginas con GitHub Pages (unir la rama a `main`), ficha de la tienda y formularios.

## En curso
- Cancelar las alarmas de Android cuando otra persona registra la toma (Firebase): listo, falta probarlo
  en el teléfono. Pendiente cambiar la llave de Firebase por una nueva (la actual pasó por el chat).
- Escanear receta con IA (falta configurar la clave `ANTHROPIC_API_KEY` en Supabase).

## Hecho recientemente
- Signos vitales: presión (con pulso), temperatura y glucosa por persona, con niveles orientativos,
  gráfica de 30 días, compartidos con la familia y en el reporte PDF.
- Versión web para iPhone con avisos aunque la app esté cerrada, y aviso a la familia cuando alguien registra una toma.
- Tutorial dentro de la app: recorrido de bienvenida (primera vez) y Ajustes → Ayuda y tutorial.
- Avisos repetidos hasta registrar la toma.
- Recordatorios por WhatsApp: se quitaron (Meta exige verificar la empresa).
