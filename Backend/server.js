require("dotenv").config();

const express = require("express");
const cors = require("cors");
const session = require("express-session");
const bcrypt = require("bcrypt");
const path = require("path");
const fs = require("fs");
const pool = require("./db");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

const frontendPath = path.join(__dirname, "../Frontend");

// Dashboard que corresponde a cada rol (ajusta los nombres a tus archivos)
const DASHBOARDS = {
    Administrador: "dashboard.html",
    Operador: "dashboard.html",
};

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(
    session({
        secret: process.env.SESSION_SECRET || "cambia-este-secreto",
        resave: false,
        saveUninitialized: false,
        cookie: {
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production" && process.env.USE_HTTPS === "true",
            maxAge: 1000 * 60 * 60 * 8, // 8 horas
        },
    })
);

// Protección del dashboard: va ANTES de express.static
function requiereSesion(req, res, next) {
    if (!req.session.usuario) {
        return res.redirect("/login.html");
    }

    next();
}

app.get("/dashboard.html", requiereSesion, (req, res) => {
    res.sendFile(path.join(frontendPath, "dashboard.html"));
});

app.get("/pronostico.html", requiereSesion, (req, res) => {
    res.sendFile(path.join(frontendPath, "pronostico.html"));
});

// Servir los archivos del frontend sin modificar su estructura
app.use(express.static(frontendPath));

// Resuelve /css/archivo y /js/archivo buscando primero en la subcarpeta
// (Frontend/css, Frontend/js) y después en la raíz de Frontend
function servirRecurso(carpeta) {
    return (req, res, next) => {
        const archivo = path.basename(req.params.archivo);
        const rutas = [
            path.join(frontendPath, carpeta, archivo),
            path.join(frontendPath, archivo),
        ];

        const ruta = rutas.find(
            (r) => fs.existsSync(r) && fs.statSync(r).isFile()
        );

        if (ruta) {
            return res.sendFile(ruta);
        }

        next();
    };
}

app.get("/css/:archivo", servirRecurso("css"));
app.get("/js/:archivo", servirRecurso("js"));

// Página principal
app.get("/", (req, res) => {
    if (req.session.usuario) {
        const destino = DASHBOARDS[req.session.usuario.rol];

        if (destino) {
            return res.redirect("/" + destino);
        }
    }

    res.sendFile(path.join(frontendPath, "login.html"));
});

// Comprobar la conexión con PostgreSQL
app.get("/api/health/db", async (req, res) => {
    try {
        const resultado = await pool.query(
            "SELECT current_database() AS base_datos, NOW() AS fecha_servidor"
        );

        res.json({
            conectado: true,
            ...resultado.rows[0],
        });
    } catch (error) {
        console.error("Error de PostgreSQL:", error.message);

        res.status(500).json({
            conectado: false,
            mensaje: "No se pudo conectar con PostgreSQL",
        });
    }
});

// Horas que abarca cada registro de pronóstico guardado
const HORAS_PERIODO = 6;
// Probabilidad (%) a partir de la cual se considera que va a llover
const UMBRAL_PROBABILIDAD = 50;

// Guarda en public.pronostico_clima si se espera lluvia en las próximas horas.
// Columnas: id_pronostico (automático), id_dispositivo (obligatorio, llave foránea),
//           lluvia_pronosticada (boolean), fecha_consulta, periodo_inicio, periodo_fin
// Las tres fechas son "timestamp without time zone": se guardan en hora local de México.
async function guardarPronostico(datos) {
    const idDispositivo = Number(process.env.ID_DISPOSITIVO);

    if (!Number.isInteger(idDispositivo) || idDispositivo <= 0) {
        throw new Error(
            "Falta ID_DISPOSITIVO en el .env (debe ser un id existente de la tabla dispositivo)"
        );
    }

    const horas = datos.hourly;

    // Primera hora del pronóstico que no haya pasado todavía
    const horaActual = datos.current.time.slice(0, 13) + ":00";
    let indice = horas.time.findIndex((t) => t >= horaActual);
    if (indice < 0) indice = 0;

    const fin = Math.min(indice + HORAS_PERIODO, horas.time.length);

    // Se espera lluvia si hay milímetros pronosticados o la probabilidad supera el umbral
    const lluviaMm = horas.rain
        .slice(indice, fin)
        .reduce((suma, valor) => suma + (valor || 0), 0);
    const probabilidadMaxima = Math.max(
        ...horas.precipitation_probability.slice(indice, fin)
    );
    const lluviaPronosticada =
        lluviaMm > 0 || probabilidadMaxima >= UMBRAL_PROBABILIDAD;

    // Open-Meteo ya devuelve la hora local ("2026-12-02T14:00")
    const periodoInicio = horas.time[indice] + ":00";
    const periodoFin = (horas.time[fin] || horas.time[fin - 1]) + ":00";
    const fechaConsulta = datos.current.time + ":00";

    // Evita duplicados: un solo registro por dispositivo y periodo
    const existe = await pool.query(
        `SELECT 1
        FROM public.pronostico_clima
        WHERE id_dispositivo = $1
        AND periodo_inicio = $2
        LIMIT 1`,
        [idDispositivo, periodoInicio]
    );

    if (existe.rowCount > 0) {
        return;
    }

    await pool.query(
        `INSERT INTO public.pronostico_clima (
            id_dispositivo,
            lluvia_pronosticada,
            fecha_consulta,
            periodo_inicio,
            periodo_fin
        )
        VALUES ($1, $2, $3, $4, $5)`,
        [idDispositivo, lluviaPronosticada, fechaConsulta, periodoInicio, periodoFin]
    );
}

// CONSULTAR INFORMACIÓN CLIMÁTICA - OPEN-METEO
app.get("/api/clima", async (req, res) => {
    // Solo usuarios con sesión activa (responde JSON, no redirige)
    if (!req.session.usuario) {
        return res.status(401).json({ mensaje: "No has iniciado sesión" });
    }

    try {
        // Coordenadas del área de secado (puedes cambiarlas en el .env)
        const latitud = Number(process.env.CLIMA_LAT) || 19.4326;
        const longitud = Number(process.env.CLIMA_LON) || -99.1332;

        // Construir URL de Open-Meteo
        const url = new URL("https://api.open-meteo.com/v1/forecast");
        url.searchParams.set("latitude", latitud);
        url.searchParams.set("longitude", longitud);

        // Variables actuales
        url.searchParams.set(
            "current",
            "temperature_2m,relative_humidity_2m,precipitation,rain,wind_speed_10m,weather_code"
        );

        // Pronóstico por hora
        url.searchParams.set(
            "hourly",
            "temperature_2m,relative_humidity_2m,precipitation_probability,rain,weather_code"
        );

        // Pronóstico por día (hoy + 3 días)
        url.searchParams.set(
            "daily",
            "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max"
        );
        url.searchParams.set("forecast_days", "4");

        // Zona horaria
        url.searchParams.set("timezone", "America/Mexico_City");

        // Realizar solicitud
        const respuesta = await fetch(url);

        if (!respuesta.ok) {
            throw new Error(`Open-Meteo respondió con estado ${respuesta.status}`);
        }

        const datos = await respuesta.json();

        // Guardar en la base de datos; si falla, el clima se muestra igual
        try {
            await guardarPronostico(datos);
        } catch (errorBD) {
            console.error("No se pudo guardar el pronóstico:", errorBD.message);
        }

        // Devolver información al frontend
        res.json({
            fuente: "Open-Meteo",
            ubicacion: { latitud, longitud },
            clima_actual: datos.current,
            pronostico_por_hora: datos.hourly,
            pronostico_diario: datos.daily,
        });
    } catch (error) {
        console.error("Error Open-Meteo:", error.message);

        res.status(500).json({
            mensaje: "No se pudo obtener la información climática",
            detalle: error.message,
        });
    }
});

// REGISTRO DE NUEVOS USUARIOS
app.post("/api/registro", async (req, res) => {
    try {
        const { nombre, apellido, correo, password } = req.body || {};

        // Validar que todos los campos sean texto
        if (
            typeof nombre !== "string" ||
            typeof apellido !== "string" ||
            typeof correo !== "string" ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                mensaje: "Todos los campos son obligatorios.",
            });
        }

        const nombreLimpio = nombre.trim();
        const apellidoLimpio = apellido.trim();
        const correoLimpio = correo.trim().toLowerCase();

        // Validar campos vacíos y longitudes
        if (!nombreLimpio || !apellidoLimpio || !correoLimpio || !password) {
            return res.status(400).json({
                mensaje: "Por favor completa todos los campos.",
            });
        }

        if (nombreLimpio.length > 50 || apellidoLimpio.length > 50) {
            return res.status(400).json({
                mensaje: "El nombre y el apellido no deben superar 50 caracteres.",
            });
        }

        if (correoLimpio.length > 254) {
            return res.status(400).json({
                mensaje: "El correo electrónico es demasiado largo.",
            });
        }

        const patronCorreo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!patronCorreo.test(correoLimpio)) {
            return res.status(400).json({
                mensaje: "Escribe un correo electrónico válido.",
            });
        }

        if (password.length < 8) {
            return res.status(400).json({
                mensaje: "La contraseña debe tener al menos 8 caracteres.",
            });
        }

        if (Buffer.byteLength(password, "utf8") > 72) {
            return res.status(400).json({
                mensaje: "La contraseña es demasiado larga.",
            });
        }

        // Cifrar la contraseña antes de guardarla
        const contrasenaCifrada = await bcrypt.hash(password, 12);

        // El rol Operador se asigna exclusivamente desde el servidor
        const resultado = await pool.query(
            `INSERT INTO public.usuario (
                id_rol,
                nombre,
                apellido,
                correo,
                contrasena_cifrada
            )
            SELECT
                id_rol,
                $1,
                $2,
                $3,
                $4
            FROM public.rol
            WHERE nombre = 'Operador'
            RETURNING id_usuario, nombre, apellido, correo`,
            [nombreLimpio, apellidoLimpio, correoLimpio, contrasenaCifrada]
        );

        if (resultado.rowCount === 0) {
            console.error("No se encontró el rol Operador en la base de datos.");

            return res.status(500).json({
                mensaje:
                    "No se pudo completar el registro. Verifica la configuración de roles.",
            });
        }

        return res.status(201).json({
            mensaje: "Cuenta creada correctamente. Ya puedes iniciar sesión.",
            usuario: resultado.rows[0],
        });
    } catch (error) {
        // Correo duplicado
        if (error.code === "23505") {
            return res.status(409).json({
                mensaje: "Ese correo electrónico ya está registrado.",
            });
        }

        console.error("Error al registrar usuario:", error.message);

        return res.status(500).json({
            mensaje: "Ocurrió un error al crear la cuenta.",
        });
    }
});

// Iniciar sesión
app.post("/api/login", async (req, res) => {
    try {
        const { correo, password } = req.body || {};

        if (
            typeof correo !== "string" ||
            typeof password !== "string" ||
            !correo ||
            !password
        ) {
            return res
                .status(400)
                .json({ mensaje: "Correo y contraseña son obligatorios" });
        }

        const resultado = await pool.query(
            `SELECT
                u.id_usuario,
                u.nombre,
                u.apellido,
                u.correo,
                u.contrasena_cifrada,
                r.nombre AS rol
            FROM public.usuario AS u
            INNER JOIN public.rol AS r
                ON u.id_rol = r.id_rol
            WHERE LOWER(u.correo) = LOWER($1)
            LIMIT 1`,
            [correo.trim()]
        );

        const usuario = resultado.rows[0];

        // Mismo mensaje en ambos casos para no revelar si el correo existe
        if (
            !usuario ||
            !(await bcrypt.compare(password, usuario.contrasena_cifrada))
        ) {
            return res
                .status(401)
                .json({ mensaje: "Correo o contraseña incorrectos" });
        }

        const destino = DASHBOARDS[usuario.rol];

        if (!destino) {
            return res
                .status(403)
                .json({ mensaje: "Tu usuario no tiene un rol válido" });
        }

        req.session.usuario = {
            id: usuario.id_usuario,
            nombre: usuario.nombre,
            apellido: usuario.apellido,
            correo: usuario.correo,
            rol: usuario.rol,
        };

        res.json({
            mensaje: "Inicio de sesión correcto",
            usuario: req.session.usuario,
            redirigir: "/" + destino,
        });
    } catch (error) {
        console.error("Error en login:", error.message);
        res.status(500).json({ mensaje: "Error interno del servidor" });
    }
});

// Datos del usuario con sesión activa
app.get("/api/sesion", (req, res) => {
    if (!req.session.usuario) {
        return res.status(401).json({ mensaje: "No has iniciado sesión" });
    }

    res.json({ usuario: req.session.usuario });
});

// Cerrar sesión
app.post("/api/logout", (req, res) => {
    req.session.destroy(() => {
        res.clearCookie("connect.sid");
        res.json({ mensaje: "Sesión cerrada" });
    });
});
// RUTA PARA RECIBIR DATOS DEL ESP32
app.post("/api/lecturas", async (req, res) => {
    try {
        const { temperatura, humedad, lluvia_detectada } = req.body;
        
        // El ID del dispositivo según tu base de datos (SIMP-001 es el id 1)
        const id_dispositivo = 1; 

        const query = `
            INSERT INTO public.lectura (id_dispositivo, temperatura, humedad, lluvia_detectada)
            VALUES ($1, $2, $3, $4) RETURNING id_lectura
        `;
        
        const resultado = await pool.query(query, [id_dispositivo, temperatura, humedad, lluvia_detectada]);
        
        console.log("Datos del ESP32 guardados:", resultado.rows[0]);
        res.status(201).json({ mensaje: "Lectura guardada", id: resultado.rows[0].id_lectura });
    } catch (error) {
        console.error("Error al guardar lectura:", error);
        res.status(500).json({ mensaje: "Error en el servidor" });
    }
});

// OBTENER LA ÚLTIMA LECTURA PARA EL DASHBOARD
app.get("/api/lecturas", async (req, res) => {
    if (!req.session.usuario) {
        return res.status(401).json({ mensaje: "No has iniciado sesión" });
    }

    try {
        // Traer la última lectura ordenada por fecha
        const resultado = await pool.query(`
            SELECT temperatura, humedad, lluvia_detectada, fecha_hora 
            FROM public.lectura 
            ORDER BY fecha_hora DESC 
            LIMIT 1
        `);

        if (resultado.rowCount > 0) {
            res.json(resultado.rows[0]);
        } else {
            res.json({ mensaje: "No hay lecturas aún" });
        }
    } catch (error) {
        console.error("Error al obtener lecturas:", error);
        res.status(500).json({ mensaje: "Error en el servidor" });
    }
});
// Ruta de API inexistente
app.use("/api", (req, res) => {
    res.status(404).json({ mensaje: "Ruta de API no encontrada" });
});

// Iniciar servidor
app.listen(PORT, () => {
    console.log(`Servidor AXIS ejecutándose en http://localhost:${PORT}`);

    // Avisos para detectar problemas de configuración del clima
    if (typeof fetch !== "function") {
        console.warn("AVISO: tu versión de Node no tiene fetch. Actualiza a Node 18 o superior.");
    }

    if (!Number.isInteger(Number(process.env.ID_DISPOSITIVO)) || Number(process.env.ID_DISPOSITIVO) <= 0) {
        console.warn("AVISO: falta ID_DISPOSITIVO en el .env. El clima se mostrará, pero no se guardará en pronostico_clima.");
    }
});