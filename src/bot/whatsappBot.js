const makeWASocket = require("baileys").default;
const {
  DisconnectReason,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion,
} = require("baileys");
const qrcode = require("qrcode-terminal");
const pino = require("pino");
const config = require("../config/config");
const logger = require("../services/logger");
const aiService = require("../services/aiService");
const sessionManager = require("../services/sessionManager");
const promptLoader = require("../services/promptLoader");
const humanModeManager = require("../services/humanModeManager");
const locationValidator = require("../services/locationValidator");
const videoService = require("../services/videoService");

class WhatsAppBot {
  constructor() {
    this.sock = null;
    this.systemPrompt = promptLoader.getPrompt();
    this.currentQR = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 3;
    this.isReconnecting = false;
  }

  async start() {
    if (this.isReconnecting) {
      console.log("Ya hay un intento de reconexión en progreso...");
      return;
    }

    this.isReconnecting = true;
    console.log("Iniciando bot de WhatsApp con Baileys...");
    config.validateApiKey();

    try {
      // Configurar autenticación multi-archivo
      const { state, saveCreds } = await useMultiFileAuthState(
        "./auth_baileys"
      );

      // Obtener versión más reciente de Baileys
      const { version, isLatest } = await fetchLatestBaileysVersion();
      console.log(
        `Usando versión de WhatsApp Web: ${version.join(
          "."
        )} (última: ${isLatest})`
      );

      // Store no es necesario en baileys v6

      // Crear socket de WhatsApp con configuración mejorada para producción
      this.sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(
            state.keys,
            pino({ level: "silent" })
          ),
        },
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
        browser: ["Chrome (Linux)", "", ""],
        generateHighQualityLinkPreview: false,
        syncFullHistory: false,
        getMessage: async () => {
          return { conversation: "No disponible" };
        },
        defaultQueryTimeoutMs: undefined,
        connectTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        qrTimeout: undefined,
        markOnlineOnConnect: false,
        msgRetryCounterCache: new Map(),
        retryRequestDelayMs: 250,
        maxMsgRetryCount: 5,
      });

      // Guardar credenciales cuando se actualicen
      this.sock.ev.on("creds.update", saveCreds);

      // Manejar actualizaciones de conexión
      this.sock.ev.on("connection.update", (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          console.log("Escanea este código QR con WhatsApp:");
          console.log("O visita: http://tu-servidor:4242/qr");
          this.currentQR = qr;
          qrcode.generate(qr, { small: true });
        }

        if (connection === "close") {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
          console.log(
            "Conexión cerrada debido a",
            lastDisconnect?.error,
            ", reconectando:",
            shouldReconnect
          );

          // Si es error 405 o 401, limpiar sesión y reiniciar con límite
          if (statusCode === 405 || statusCode === 401 || statusCode === 403) {
            this.reconnectAttempts++;

            if (this.reconnectAttempts > this.maxReconnectAttempts) {
              console.log(
                "❌ Máximo de intentos de reconexión alcanzado. Por favor usa el botón de reiniciar sesión en /qr"
              );
              this.isReconnecting = false;
              return;
            }

            console.log(
              `Error ${statusCode} detectado. Intento ${this.reconnectAttempts}/${this.maxReconnectAttempts}. Limpiando sesión...`
            );
            this.clearSession();

            this.isReconnecting = false;
            setTimeout(() => this.start(), 5000);
          } else if (
            shouldReconnect &&
            statusCode !== DisconnectReason.loggedOut
          ) {
            this.reconnectAttempts = 0;
            this.isReconnecting = false;
            setTimeout(() => this.start(), 5000);
          } else {
            this.isReconnecting = false;
          }
        } else if (connection === "open") {
          console.log("¡Bot de WhatsApp conectado y listo!");
          this.currentQR = null;
          this.reconnectAttempts = 0;
          this.isReconnecting = false;
          logger.log("SYSTEM", "Bot iniciado correctamente con Baileys");
          sessionManager.startCleanupTimer(this.sock);
        }
      });
    } catch (error) {
      console.error("Error iniciando bot:", error);
      this.isReconnecting = false;

      if (this.reconnectAttempts < this.maxReconnectAttempts) {
        this.reconnectAttempts++;
        console.log(
          `Reintentando en 5 segundos... (${this.reconnectAttempts}/${this.maxReconnectAttempts})`
        );
        setTimeout(() => this.start(), 5000);
      }
    }

    // Manejar mensajes entrantes
    this.sock.ev.on("messages.upsert", async (m) => {
      try {
        const msg = m.messages[0];
        if (!msg.message) return;

        // ========== LOGS DETALLADOS PARA DEBUG ==========
        console.log("\n========== NUEVO MENSAJE ==========");
        console.log("msg.key completo:", JSON.stringify(msg.key, null, 2));
        console.log("msg.key.remoteJid:", msg.key.remoteJid);
        console.log("msg.key.fromMe:", msg.key.fromMe);
        console.log("msg.key.id:", msg.key.id);
        console.log("msg.key.participant:", msg.key.participant);
        console.log("msg.pushName:", msg.pushName);
        console.log("msg.verifiedBizName:", msg.verifiedBizName);

        // Información adicional del mensaje
        if (msg.message) {
          console.log("Tipos de mensaje disponibles:", Object.keys(msg.message));
        }

        // Si hay extendedTextMessage, puede tener info del contexto
        if (msg.message?.extendedTextMessage?.contextInfo) {
          console.log("contextInfo:", JSON.stringify(msg.message.extendedTextMessage.contextInfo, null, 2));
        }

        // Verificar si hay información en participant o sender
        console.log("msg.participant:", msg.participant);
        console.log("msg.sender (si existe):", msg.sender);

        // Log del objeto msg completo (primeros niveles)
        const msgKeys = Object.keys(msg);
        console.log("Propiedades disponibles en msg:", msgKeys);

        // Si es un LID, intentar obtener más info
        const remoteJid = msg.key.remoteJid;
        if (remoteJid && remoteJid.includes("@lid")) {
          console.log("⚠️ DETECTADO LID - Buscando número real...");
          // Intentar obtener del store si existe
          if (this.sock.store) {
            const contact = this.sock.store.contacts?.[remoteJid];
            console.log("Contact from store:", contact);
          }
        }
        console.log("====================================\n");
        // ========== FIN LOGS DEBUG ==========

        // Log para debugging
        console.log(
          "Mensaje recibido - fromMe:",
          msg.key.fromMe,
          "remoteJid:",
          msg.key.remoteJid,
          "senderPn:",
          msg.key.senderPn
        );

        // Ignorar mensajes propios
        if (msg.key.fromMe) {
          console.log("Ignorando mensaje propio");
          return;
        }

        // Obtener el número del remitente
        // Priorizar senderPn (número real) sobre remoteJid (puede ser LID)
        const from = msg.key.senderPn || msg.key.remoteJid;
        const chatId = msg.key.remoteJid; // Mantener remoteJid para enviar respuestas
        const isGroup = from.endsWith("@g.us");

        console.log(`📱 Número real: ${from}, Chat ID: ${chatId}`);

        // Solo responder a mensajes privados
        if (isGroup) return;

        // Obtener el texto del mensaje
        const conversation =
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          "";

        // Ignorar mensajes sin texto
        if (!conversation || conversation.trim() === "") {
          console.log("Mensaje ignorado - Sin contenido de texto");
          return;
        }

        // Extraer información del usuario
        const userId = from.replace("@s.whatsapp.net", "");
        const userName = msg.pushName || userId;

        await logger.log("cliente", conversation, userId, userName);

        // Verificar si está en modo humano o soporte
        const isHuman = await humanModeManager.isHumanMode(userId);
        const isSupport = await humanModeManager.isSupportMode(userId);

        if (isHuman || isSupport) {
          const mode = isSupport ? "SOPORTE" : "HUMANO";
          await logger.log(
            "SYSTEM",
            `Mensaje ignorado - Modo ${mode} activo para ${userName} (${userId})`
          );
          return;
        }

        // Validar ubicación si el mensaje contiene información de ubicación
        const locationValidation =
          locationValidator.validateMessageLocation(conversation);

        if (locationValidation.invalidLocations.length > 0) {
          // Se detectó una ubicación inválida
          const rejectionMessage =
            locationValidator.getLocationRejectionMessage(userName);
          await this.sock.sendMessage(chatId, { text: rejectionMessage });
          await logger.log("bot", rejectionMessage, userId, userName);
          await logger.log(
            "SYSTEM",
            `Ubicación rechazada para ${userName} (${userId}): ${locationValidation.invalidLocations.join(
              ", "
            )} en mensaje: ${conversation}`
          );
          return;
        }

        // Procesar mensaje y generar respuesta
        const response = await this.processMessage(
          userId,
          conversation,
          chatId,
          locationValidation
        );

        // Enviar respuesta
        await this.sock.sendMessage(chatId, { text: response });
        await logger.log("bot", response, userId, userName);
      } catch (error) {
        await this.handleError(error, m.messages[0]);
      }
    });
  }

  async processMessage(userId, userMessage, chatId, locationValidation = null) {
    // Verificar si es el primer mensaje (sesión vacía)
    const sessionMessages = await sessionManager.getMessages(userId, chatId);
    const isFirstMessage = sessionMessages.length === 0;

    // Agregar mensaje del usuario a la sesión
    await sessionManager.addMessage(userId, "user", userMessage, chatId);

    // Preparar mensajes para la IA
    let systemPrompt = this.systemPrompt;

    // Si se encontraron ubicaciones válidas, añadir contexto al prompt
    if (
      locationValidation &&
      locationValidation.isValid &&
      locationValidation.foundLocations.length > 0
    ) {
      systemPrompt += `\n\nNOTA: El usuario ha mencionado una ubicación válida: ${locationValidation.foundLocations.join(
        ", "
      )}. Esta ubicación está dentro del área metropolitana de CDMX y es operable para nuestros servicios.`;
    }


    const messages = [
      { role: "system", content: systemPrompt },
      ...(await sessionManager.getMessages(userId, chatId)),
    ];

    // Generar respuesta con IA
    const aiResponse = await aiService.generateResponse(messages);

    // Verificar si la respuesta contiene el marcador de activar soporte
    if (aiResponse.includes("{{ACTIVAR_SOPORTE}}")) {
      // Remover el marcador de la respuesta
      const cleanResponse = aiResponse
        .replace("{{ACTIVAR_SOPORTE}}", "")
        .trim();

      // Activar modo soporte
      await humanModeManager.setMode(userId, "support");
      await sessionManager.updateSessionMode(userId, chatId, "support");

      // Agregar respuesta limpia a la sesión
      await sessionManager.addMessage(
        userId,
        "assistant",
        cleanResponse,
        chatId
      );

      // Registrar en logs
      await logger.log(
        "SYSTEM",
        `Modo SOPORTE activado automáticamente para ${userId}`
      );

      return cleanResponse;
    }

    // Verificar si la respuesta contiene el marcador de enviar video
    const videoMatch = aiResponse.match(/\{\{ENVIAR_VIDEO:([^}]+)\}\}/);
    if (videoMatch) {
      const projectName = videoMatch[1].trim();
      console.log(`\n🎬 ========== ENVÍO DE VIDEO (MARCADOR) ==========`);
      console.log(`📌 Marcador detectado: {{ENVIAR_VIDEO:${projectName}}}`);
      console.log(`👤 Usuario: ${userId}`);
      console.log(`💬 Chat: ${chatId}`);

      const cleanResponse = aiResponse
        .replace(/\{\{ENVIAR_VIDEO:[^}]+\}\}/g, "")
        .trim();

      console.log(`📝 Respuesta limpia: ${cleanResponse.substring(0, 50)}...`);

      // Agregar respuesta limpia a la sesión
      await sessionManager.addMessage(
        userId,
        "assistant",
        cleanResponse,
        chatId
      );

      // Buscar y enviar el video en background
      console.log(`🚀 Iniciando envío de video...`);
      this.sendProjectVideo(chatId, userId, projectName);

      return cleanResponse;
    }

    // FALLBACK: Si la IA no puso el marcador pero el usuario pidió video, detectar automáticamente
    const videoDetection = this.detectVideoRequest(userMessage);
    if (videoDetection && videoDetection.projectName) {
      // Solo activar si:
      // 1. El usuario mencionó un proyecto específico (no genérico)
      // 2. La IA NO está pidiendo más información
      const aiIsAskingForInfo = /\?|cu[áa]l|qu[ée] (?:proyecto|desarrollo|nombre)|d[ií]me|ind[ií]came|proporcion/i.test(aiResponse);
      const aiMentionsVideo = /video|avance|env[íi]o|comparto|muestro/i.test(aiResponse);

      // Caso 1: Petición genérica → enviar video de avance del mes actual
      if (videoDetection.isGeneric) {
        const meses = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
                       'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
        const mesActual = meses[new Date().getMonth()];
        const searchTerm = `avance ${mesActual}`;

        console.log(`\n🎬 ========== ENVÍO DE VIDEO GENÉRICO ==========`);
        console.log(`📌 Petición genérica detectada, buscando: "${searchTerm}"`);
        console.log(`👤 Usuario: ${userId}`);
        console.log(`💬 Chat: ${chatId}`);

        // Agregar respuesta a la sesión
        await sessionManager.addMessage(userId, "assistant", aiResponse, chatId);

        // Buscar y enviar el video en background
        console.log(`🚀 Iniciando envío de video...`);
        this.sendProjectVideo(chatId, userId, searchTerm);

        return aiResponse;
      }

      // Caso 2: Petición específica → solo enviar si la IA no está pidiendo más info
      if (aiMentionsVideo && !aiIsAskingForInfo) {
        console.log(`\n🎬 ========== ENVÍO DE VIDEO (AUTO-DETECTADO) ==========`);
        console.log(`📌 Usuario pidió video, proyecto detectado: "${videoDetection.projectName}"`);
        console.log(`📌 IA mencionó video en respuesta, enviando automáticamente`);
        console.log(`👤 Usuario: ${userId}`);
        console.log(`💬 Chat: ${chatId}`);

        // Agregar respuesta a la sesión
        await sessionManager.addMessage(userId, "assistant", aiResponse, chatId);

        // Buscar y enviar el video en background
        console.log(`🚀 Iniciando envío de video...`);
        this.sendProjectVideo(chatId, userId, videoDetection.projectName);

        return aiResponse;
      } else if (aiIsAskingForInfo) {
        console.log(`📌 La IA está pidiendo más información sobre el proyecto, no se envía video automáticamente`);
      }
    }

    // Agregar respuesta de IA a la sesión
    await sessionManager.addMessage(userId, "assistant", aiResponse, chatId);

    return aiResponse;
  }

  /**
   * Busca y envía un video de proyecto al cliente
   * @param {string} chatId - ID del chat de WhatsApp
   * @param {string} userId - ID del usuario
   * @param {string} projectName - Nombre del proyecto/desarrollo
   */
  /**
   * Detecta si el usuario está pidiendo un video y extrae el término de búsqueda
   * @param {string} message - Mensaje del usuario
   * @returns {object|null} - {projectName, isGeneric} o null si no pide video
   */
  detectVideoRequest(message) {
    const msg = message.toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, ''); // Quitar acentos

    // Patrones que indican solicitud de video
    const videoPatterns = [
      /(?:manda|envia|enviame|mandame|pasame|comparteme|quiero|dame|muestra|enseña).*(?:video|avance|adelanto)/i,
      /(?:video|avance|adelanto).*(?:de|del|sobre)/i,
      /(?:como va|como esta|como anda).*(?:obra|proyecto|desarrollo|avance)/i,
      /(?:tienes?|hay|tienen).*video/i,
      /video.*(?:avance|obra|proyecto|mes|diciembre|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre)/i,
      /avance.*(?:mes|obra|diciembre|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre)/i,
    ];

    const isVideoRequest = videoPatterns.some(pattern => pattern.test(msg));

    if (!isVideoRequest) {
      return null;
    }

    // Palabras genéricas que NO son nombres de proyecto
    const genericWords = [
      'avance', 'avances', 'adelanto', 'adelantos', 'video', 'videos',
      'mes', 'este', 'actual', 'ultimo', 'reciente', 'obra', 'obras',
      'proyecto', 'proyectos', 'desarrollo', 'desarrollos', 'mi', 'mis',
      // Meses del año
      'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
      'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
    ];

    // Palabras a ignorar (stop words)
    const stopWords = [
      'me', 'podrias', 'puedes', 'mandar', 'enviar', 'un', 'una', 'el', 'la', 'los', 'las',
      'de', 'del', 'por', 'favor', 'quiero', 'ver', 'dame', 'manda', 'envia', 'enviame', 'mandame',
      'pasame', 'comparteme', 'muestra', 'como', 'va', 'esta', 'anda', 'tienes', 'tienen', 'hay',
      'sobre', 'con', 'ustedes', 'tengo', 'yo', 'que', 'para'
    ];

    // Limpiar el mensaje y extraer palabras
    const words = msg
      .replace(/[^a-z0-9\s]/gi, ' ')
      .split(/\s+/)
      .filter(word => word.length >= 2 && !stopWords.includes(word));

    // Separar palabras específicas (posibles nombres de proyecto) de genéricas
    const specificWords = words.filter(word => !genericWords.includes(word));
    const hasGenericWords = words.some(word => genericWords.includes(word));

    console.log(`🔍 Detección de video - Palabras: [${words.join(', ')}]`);
    console.log(`🔍 Palabras específicas (posible proyecto): [${specificWords.join(', ')}]`);

    // Si hay palabras específicas, es una petición de proyecto concreto
    if (specificWords.length > 0) {
      return {
        projectName: specificWords.join(' '),
        isGeneric: false
      };
    }

    // Si solo hay palabras genéricas, es una petición genérica
    if (hasGenericWords) {
      return {
        projectName: words.join(' '),
        isGeneric: true
      };
    }

    // No se detectó petición válida
    return null;
  }

  async sendProjectVideo(chatId, userId, projectName) {
    const fs = require("fs").promises;

    try {
      console.log(`🔍 Buscando video para proyecto: ${projectName}`);

      // Buscar videos que coincidan con el nombre del proyecto
      const videos = await videoService.searchByProject(projectName);

      if (videos.length === 0) {
        // No se encontró video, notificar al usuario
        const noVideoMsg = `Lo siento, no tenemos un video de avance disponible para "${projectName}" en este momento. Un asesor podrá proporcionarte más información.`;
        await this.sock.sendMessage(chatId, { text: noVideoMsg });
        await logger.log("bot", noVideoMsg, userId);
        await logger.log(
          "SYSTEM",
          `No se encontró video para proyecto: ${projectName}`
        );
        return;
      }

      // Tomar el video más reciente
      const video = videos[0];
      console.log(`📹 Video encontrado: ${video.filename} (${video.sizeFormatted})`);
      console.log(`🚀 Enviando como video...`);

      // Leer el archivo de video
      const videoBuffer = await fs.readFile(video.path);

      // Siempre intentar enviar como video primero
      try {
        await this.sock.sendMessage(chatId, {
          video: videoBuffer,
          caption: `🎬 Video de avance: ${projectName.toUpperCase()}\n📅 Actualizado: ${new Date(
            video.modifiedAt
          ).toLocaleDateString("es-MX")}`,
          mimetype: "video/mp4",
          gifPlayback: false,
        });
        console.log(`✅ Video enviado como VIDEO exitosamente`);
      } catch (videoError) {
        // Si falla como video, intentar como documento
        console.log(`⚠️ Falló como video, intentando como documento: ${videoError.message}`);
        await this.sock.sendMessage(chatId, {
          document: videoBuffer,
          fileName: `Avance_${projectName.replace(/\s+/g, '_')}.mp4`,
          mimetype: "video/mp4",
          caption: `🎬 Video de avance: ${projectName.toUpperCase()}\n📅 Actualizado: ${new Date(
            video.modifiedAt
          ).toLocaleDateString("es-MX")}`,
        });
        console.log(`✅ Video enviado como DOCUMENTO`);
      }

      await logger.log(
        "bot",
        `[VIDEO ENVIADO: ${video.filename}] Video de avance de ${projectName}`,
        userId
      );

      console.log(`✅ Video enviado exitosamente a ${userId}`);
    } catch (error) {
      console.error("❌ Error enviando video:", error);
      await logger.log(
        "ERROR",
        `Error enviando video de ${projectName}: ${error.message}`,
        userId
      );

      // Notificar al usuario del error
      try {
        await this.sock.sendMessage(chatId, {
          text: "Hubo un problema al enviar el video. Un asesor te contactará para compartirlo.",
        });
      } catch (e) {
        console.error("Error enviando mensaje de error:", e);
      }
    }
  }

  async handleError(error, message) {
    console.error("Error procesando mensaje:", error);

    const chatId = message.key.remoteJid;
    // Usar senderPn si está disponible para obtener el número real
    const from = message.key.senderPn || message.key.remoteJid;
    const userId = from.replace("@s.whatsapp.net", "");

    let errorMessage = "Lo siento, ocurrió un error. Inténtalo de nuevo.";

    if (
      error.message?.includes("autenticación") ||
      error.message?.includes("API key")
    ) {
      errorMessage =
        "Error de configuración del bot. Por favor, contacta al administrador.";
    }

    try {
      await this.sock.sendMessage(chatId, { text: errorMessage });
      logger.log("ERROR", error.message, userId);
    } catch (sendError) {
      console.error("Error enviando mensaje de error:", sendError);
    }
  }

  async stop() {
    console.log("Cerrando bot...");
    if (this.sock) {
      this.sock.end();
    }
  }

  async clearSession() {
    const fs = require("fs").promises;
    const path = require("path");
    const authPath = path.join(process.cwd(), "auth_baileys");

    try {
      await fs.rm(authPath, { recursive: true, force: true });
      console.log("Sesión eliminada correctamente");
    } catch (err) {
      console.log("No había sesión previa o ya fue eliminada");
    }
  }

  async logout() {
    console.log("Cerrando sesión de WhatsApp...");
    try {
      this.reconnectAttempts = 0;
      this.isReconnecting = false;

      if (this.sock) {
        try {
          await this.sock.logout();
        } catch (err) {
          console.log("Error al hacer logout:", err.message);
        }
      }

      await this.clearSession();

      // Reiniciar el bot para generar nuevo QR
      setTimeout(() => this.start(), 2000);
      return true;
    } catch (error) {
      console.error("Error al cerrar sesión:", error);
      return false;
    }
  }
}

module.exports = WhatsAppBot;
