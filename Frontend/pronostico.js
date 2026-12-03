(function () {
  "use strict";

  const HORAS_A_MOSTRAR = 8;
  const INTERVALO_MS = 10 * 60 * 1000; // 10 minutos

  // Códigos de clima de Open-Meteo (WMO) -> icono y texto
  function climaDesdeCodigo(codigo) {
    if (codigo === 0) return { icono: "☀️", texto: "Despejado" };
    if (codigo === 1) return { icono: "🌤️", texto: "Mayormente despejado" };
    if (codigo === 2) return { icono: "⛅", texto: "Parcialmente nublado" };
    if (codigo === 3) return { icono: "☁️", texto: "Nublado" };
    if (codigo === 45 || codigo === 48) return { icono: "🌫️", texto: "Niebla" };
    if (codigo >= 51 && codigo <= 57) return { icono: "🌦️", texto: "Llovizna" };
    if (codigo >= 61 && codigo <= 67) return { icono: "🌧️", texto: "Lluvia" };
    if (codigo >= 71 && codigo <= 77) return { icono: "❄️", texto: "Nieve" };
    if (codigo >= 80 && codigo <= 82) return { icono: "🌧️", texto: "Chubascos" };
    if (codigo === 85 || codigo === 86) return { icono: "❄️", texto: "Chubascos de nieve" };
    if (codigo >= 95) return { icono: "⛈️", texto: "Tormenta" };
    return { icono: "❔", texto: "Sin datos" };
  }

  const redondear = (n) => Math.round(n);

  function celda(texto, clase, titulo) {
    const td = document.createElement("td");
    td.textContent = texto;
    if (clase) td.className = clase;
    if (titulo) td.title = titulo;
    return td;
  }

  function ponerAviso(nivel, texto) {
    const el = document.getElementById("aviso");
    el.dataset.nivel = nivel;
    el.textContent = texto;
  }

  function dibujarHoras(horas, indice) {
    const cuerpo = document.getElementById("tabla-horas");
    cuerpo.replaceChildren();

    const fin = Math.min(indice + HORAS_A_MOSTRAR, horas.time.length);

    for (let i = indice; i < fin; i++) {
      const clima = climaDesdeCodigo(horas.weather_code[i]);
      const fila = document.createElement("tr");

      fila.append(
        celda(horas.time[i].slice(11, 16)),
        celda(clima.icono, "", clima.texto),
        celda(redondear(horas.temperature_2m[i]) + "°C"),
        celda(redondear(horas.relative_humidity_2m[i]) + "%")
      );

      cuerpo.appendChild(fila);
    }
  }

  function nombreDia(fechaIso) {
    // "2026-12-03" -> "jue 3 dic" (se arma con año/mes/día para evitar desfases de zona horaria)
    const [a, m, d] = fechaIso.split("-").map(Number);
    return new Date(a, m - 1, d).toLocaleDateString("es-MX", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  }

  function dibujarDias(diario) {
    const contenedor = document.getElementById("dias");
    contenedor.replaceChildren();

    // Índice 0 es hoy; se muestran los 3 siguientes
    for (let i = 1; i < diario.time.length && i <= 3; i++) {
      const clima = climaDesdeCodigo(diario.weather_code[i]);

      const tarjeta = document.createElement("article");
      tarjeta.className = "dia";

      const nombre = document.createElement("span");
      nombre.className = "dia-nombre";
      nombre.textContent = nombreDia(diario.time[i]) + " · " + clima.texto;

      const temp = document.createElement("span");
      temp.className = "dia-temp";
      temp.textContent =
        clima.icono + " " + redondear(diario.temperature_2m_max[i]) + "°C";

      const extra = document.createElement("span");
      extra.className = "dia-extra";
      extra.textContent =
        "Mín " + redondear(diario.temperature_2m_min[i]) + "°C · Lluvia " +
        diario.precipitation_probability_max[i] + " %";

      tarjeta.append(nombre, temp, extra);
      contenedor.appendChild(tarjeta);
    }
  }

  async function cargarClima() {
    try {
      const res = await fetch("/api/clima");

      if (res.status === 401) {
        window.location.href = "/login.html";
        return;
      }
      if (!res.ok) throw new Error("Respuesta " + res.status);

      const datos = await res.json();
      const actual = datos.clima_actual;
      const horas = datos.pronostico_por_hora;
      const diario = datos.pronostico_diario;

      // Primera hora del pronóstico que no haya pasado todavía
      const horaActual = actual.time.slice(0, 13) + ":00";
      let indice = horas.time.findIndex((t) => t >= horaActual);
      if (indice < 0) indice = 0;

      dibujarHoras(horas, indice);
      dibujarDias(diario);

      // Aviso de lluvia para las próximas 6 horas
      const proximas = horas.precipitation_probability.slice(indice, indice + 6);
      const maximo = Math.max(...proximas);

      if (actual.rain > 0) {
        ponerAviso("alto", "Está lloviendo ahora. Cubre el producto que esté secando.");
      } else if (maximo >= 60) {
        ponerAviso("alto", "Riesgo alto de lluvia en las próximas 6 horas (" + maximo + " %). Prepara la cubierta.");
      } else if (maximo >= 30) {
        ponerAviso("medio", "Posible lluvia en las próximas 6 horas (" + maximo + " %). Vigila el clima.");
      } else {
        ponerAviso("bajo", "Sin riesgo de lluvia en las próximas 6 horas. Buen momento para secar.");
      }

      document.getElementById("actualizado").textContent =
        "Actualizado a las " + actual.time.slice(11, 16);
    } catch (error) {
      console.error("Error al cargar el clima:", error);
      ponerAviso("error", "No se pudo cargar el clima. Intenta de nuevo en unos minutos.");
    }
  }

  // "Cerrar" ahora es un enlace del menú: se evita ir directo a login.html
  // para cerrar primero la sesión en el servidor.
  document.getElementById("btn-salir").addEventListener("click", async (evento) => {
    evento.preventDefault();
    try {
      await fetch("/api/logout", { method: "POST" });
    } finally {
      window.location.href = "/login.html";
    }
  });

  cargarClima();
  setInterval(cargarClima, INTERVALO_MS);
})();