/* =============================================================================
   SIAM — Primer administrador de una base nueva
   -----------------------------------------------------------------------------
   En una base recién instalada nadie tiene roles todavía, así que nadie puede
   entrar a Administración para asignarlos. Este script le da el rol
   Administrador a UN usuario existente del sistema antiguo (tabla USUARIO).
   Desde SIAM, ese administrador asigna después el resto de los roles.

   Uso:
     1. Ejecutar antes sql/siam_scripts.sql completo.
     2. Escribir abajo el ALIAS con el que esa persona entra al sistema.
     3. Ejecutar. Se puede repetir sin problema: si ya tiene el rol, no hace nada.

   Solo agrega una fila en SISTEMA_USUARIO_ROL. No modifica tablas legacy.
   ============================================================================= */

DECLARE @alias VARCHAR(30) = '';   -- <<< escribir aquí el alias del administrador

DECLARE @cod_usu VARCHAR(7), @id_rol INT, @nombre VARCHAR(200), @cod_emp VARCHAR(3);

IF LTRIM(RTRIM(@alias)) = ''
BEGIN
    PRINT 'Falta escribir el alias del administrador en la variable @alias.';
    RETURN;
END

SELECT @cod_usu = u.COD_USU,
       @nombre  = LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))),
       @cod_emp = s.COD_EMP
FROM dbo.USUARIO u
LEFT JOIN dbo.SUCURSAL s ON s.COD_SUC = u.COD_SUC
WHERE u.ALIAS = @alias AND u.baja = '0';

SELECT @id_rol = id FROM dbo.SISTEMA_ROLES WHERE nombre = 'Administrador';

IF @cod_usu IS NULL
    PRINT 'No existe un usuario activo (baja = 0) con el alias ' + @alias + '.';
ELSE IF @id_rol IS NULL
    PRINT 'No existe el rol Administrador: ejecutar primero sql/siam_scripts.sql.';
ELSE IF ISNULL(@cod_emp, '') <> '001'
    PRINT 'El usuario ' + @alias + ' no pertenece a la empresa 001 (MAC): SIAM no lo dejaría entrar. Elegir otro usuario.';
ELSE IF EXISTS (SELECT 1 FROM dbo.SISTEMA_USUARIO_ROL WHERE cod_usu = @cod_usu AND id_rol = @id_rol)
    PRINT @nombre + ' (' + @cod_usu + ') ya era Administrador.';
ELSE
BEGIN
    INSERT INTO dbo.SISTEMA_USUARIO_ROL (cod_usu, id_rol, asignadoAt)
    VALUES (@cod_usu, @id_rol, GETDATE());
    PRINT @nombre + ' (' + @cod_usu + ') ahora es Administrador.';
END
GO
