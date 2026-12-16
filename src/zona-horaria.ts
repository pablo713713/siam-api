/**
 * Hora de Bolivia para todo el backend. Se importa primero en main.ts, antes de
 * crear cualquier fecha.
 *
 * La base guarda fechas sin zona horaria (datetime) en hora de Bolivia: así lo
 * hace el sistema anterior y GETDATE() del servidor. Con esto, `new Date()` y
 * las fechas leídas de la base se interpretan en esa misma hora. Se puede
 * cambiar con la variable de entorno TZ.
 */
process.env.TZ = process.env.TZ || 'America/La_Paz';
