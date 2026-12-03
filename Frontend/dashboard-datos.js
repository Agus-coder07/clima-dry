/* ============================================================
   DATOS DEL DASHBOARD (Sesión, Clima, Reloj y Sensores ESP32)
   ============================================================ */
(function () {
  "use strict";

  const ZONA = "America/Mexico_City";
  const INTERVALO_CLIMA_MS = 10 * 60 * 1000; // 10 minutos
  const INTERVALO_SENSORES_MS = 3000; // 3 segundos para los datos del ESP32

  function iconoDesdeCodigo(codigo) {
    if (codigo === 0) return "☀️";
    if (codigo === 1) return "🌤️";
    if (codigo === 2) return "⛅";
    if (codigo === 3) return "☁️";
    if (codigo === 45 || codigo === 48) return "🌫️";
    if (codigo >= 51 && codigo <= 57) return "🌦️";
    if (codigo >= 61 && codigo <= 67) return "🌧️";
    if (codigo >= 71 && codigo <= 77) return "❄️";
    if (codigo >= 80 && codigo <= 82) return "🌧️";
    if (codigo === 85 || codigo === 86) return "❄️";
    if (codigo >= 95) return "⛈️";
    return "⛅";
  }

  function poner(id, texto) {
    const el = document.getElementById(id);
    if (el) el.textContent = texto;
  }

  // ---------- USUARIO ----------
  async function cargarSesion() {
    try {
      const res = await fetch("/api/sesion");
      if (res.status === 401) {
        window.location.href = "/login.html";
        return;
      }
      const { usuario } = await res.json();
      poner("nombre-usuario", usuario.nombre);
    } catch (error) {
      console.error("No se pudo cargar la sesión:", error);
    }
  }

  // ---------- CLIMA ----------
  async function cargarClima() {
    try {
      const res = await fetch("/api/clima");
      if (res.status === 401) {
        window.location.href = "/login.html";
        return;
      }
      if (!res.ok) throw new Error("Respuesta " + res.status);
      const { clima_actual: actual } = await res.json();
      poner("icono-pronostico", iconoDesdeCodigo(actual.weather_code));
    } catch (error) {
      console.error("Error al cargar el clima:", error);
    }
  }

  // ---------- SENSORES ESP32 (NUEVO) ----------
  async function actualizarSensores() {
    try {
      // Pedimos los datos al backend
      const res = await fetch('/api/lecturas', { credentials: 'include' });
      
      if (res.ok) {
        const datos = await res.json();
        
        if (datos.temperatura !== undefined) {
          // Actualizamos los IDs del HTML. 
          // Asegúrate de que estos IDs coincidan con tu dashboard.html
          poner('valor-temperatura', datos.temperatura + ' °C');
          poner('valor-humedad', datos.humedad + ' %');
          
          // Actualizar el estado del riel
          if (datos.lluvia_detectada) {
            poner('estado-riel', 'Retraído');
          } else {
            poner('estado-riel', 'Extendido');
          }
        } else {
            // Si no hay datos o el backend manda un mensaje
            console.log("Esperando datos del ESP32...");
        }
      } else if (res.status === 401) {
        window.location.href = "/login.html";
      }
    } catch (error) {
      console.error("Error al conectar con la API de lecturas:", error);
    }
  }

  // ---------- DÍA Y HORA ----------
  function actualizarReloj() {
    const ahora = new Date();
    let dia = ahora.toLocaleDateString("es-MX", { weekday: "long", timeZone: ZONA });
    dia = dia.charAt(0).toUpperCase() + dia.slice(1);
    const hora = ahora.toLocaleTimeString("es-MX", {
      hour: "2-digit", minute: "2-digit", hour12: false, timeZone: ZONA,
    });
    poner("valor-dia", dia);
    poner("valor-hora", hora);
  }

  // ---------- CERRAR SESIÓN ----------
  const salir = document.querySelector(".icono-salir");
  if (salir) {
    salir.addEventListener("click", async (evento) => {
      evento.preventDefault();
      try {
        await fetch("/api/logout", { method: "POST" });
      } finally {
        window.location.href = "/login.html";
      }
    });
  }

  // ---------- ARRANQUE ----------
  cargarSesion();
  cargarClima();
  actualizarReloj();
  actualizarSensores(); // Llamamos a los sensores por primera vez

  // Configurar los intervalos de tiempo
  setInterval(cargarClima, INTERVALO_CLIMA_MS);
  setInterval(actualizarReloj, 1000);
  setInterval(actualizarSensores, INTERVALO_SENSORES_MS); // Cada 3 segundos
})();