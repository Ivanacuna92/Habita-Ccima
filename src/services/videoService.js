const ffmpeg = require("fluent-ffmpeg");
const path = require("path");
const fs = require("fs").promises;

const VIDEOS_DIR = path.join(process.cwd(), "data", "videos");

// Cola de procesamiento para no saturar el servidor
let processingQueue = [];
let isProcessing = false;

class VideoService {
  constructor() {
    this.ensureDirectory();
  }

  async ensureDirectory() {
    try {
      await fs.mkdir(VIDEOS_DIR, { recursive: true });
    } catch (err) {
      console.error("Error creando directorio de videos:", err);
    }
  }

  /**
   * Comprime un video y lo guarda
   * @param {Buffer} inputBuffer - Buffer del video original
   * @param {string} originalName - Nombre original del archivo
   * @param {string} projectName - Nombre del proyecto (para organización)
   * @returns {Promise<object>} - Info del video comprimido
   */
  async compressAndSave(inputBuffer, originalName, projectName = "general") {
    return new Promise(async (resolve, reject) => {
      try {
        // Crear nombre único para el archivo
        const timestamp = Date.now();
        const safeName = this.sanitizeFilename(projectName);
        const ext = path.extname(originalName) || ".mp4";
        const tempInput = path.join(VIDEOS_DIR, `temp_${timestamp}${ext}`);
        const outputName = `${safeName}_${timestamp}.mp4`;
        const outputPath = path.join(VIDEOS_DIR, outputName);

        // Eliminar videos anteriores del mismo proyecto
        await this.deleteOldProjectVideos(safeName);

        // Guardar archivo temporal
        await fs.writeFile(tempInput, inputBuffer);

        // Obtener info del video original
        const originalSize = inputBuffer.length;

        // Agregar a la cola
        processingQueue.push({
          tempInput,
          outputPath,
          outputName,
          originalSize,
          projectName: safeName,
          resolve,
          reject,
        });

        // Procesar cola
        this.processQueue();
      } catch (error) {
        reject(error);
      }
    });
  }

  async processQueue() {
    if (isProcessing || processingQueue.length === 0) return;

    isProcessing = true;
    const job = processingQueue.shift();

    try {
      const result = await this.processVideo(job);
      job.resolve(result);
    } catch (error) {
      job.reject(error);
    }

    isProcessing = false;

    // Procesar siguiente en cola
    if (processingQueue.length > 0) {
      this.processQueue();
    }
  }

  processVideo(job) {
    return new Promise((resolve, reject) => {
      const { tempInput, outputPath, outputName, originalSize, projectName } =
        job;

      console.log(`Comprimiendo video: ${outputName}`);

      ffmpeg(tempInput)
        .outputOptions([
          "-threads 2", // Limitar a 2 hilos para no afectar el bot
          "-c:v libx264", // Codec de video H.264
          "-crf 28", // Calidad (23-28 es bueno, mayor = más compresión)
          "-preset faster", // Balance velocidad/compresión
          "-vf scale=-2:720", // Escalar a 720p manteniendo aspect ratio
          "-c:a aac", // Codec de audio AAC
          "-b:a 128k", // Bitrate de audio
          "-movflags +faststart", // Optimizar para streaming
        ])
        .on("start", (cmd) => {
          console.log(`FFmpeg iniciado: ${cmd}`);
        })
        .on("progress", (progress) => {
          if (progress.percent) {
            console.log(`Progreso: ${Math.round(progress.percent)}%`);
          }
        })
        .on("end", async () => {
          try {
            // Eliminar archivo temporal
            await fs.unlink(tempInput);

            // Obtener tamaño del archivo comprimido
            const stats = await fs.stat(outputPath);
            const compressedSize = stats.size;
            const savings = Math.round(
              (1 - compressedSize / originalSize) * 100
            );

            console.log(
              `Video comprimido: ${outputName} (${this.formatSize(
                originalSize
              )} -> ${this.formatSize(compressedSize)}, -${savings}%)`
            );

            resolve({
              success: true,
              filename: outputName,
              path: outputPath,
              projectName,
              originalSize,
              compressedSize,
              savings: `${savings}%`,
              message: `Video comprimido exitosamente. Ahorro: ${savings}%`,
            });
          } catch (err) {
            reject(err);
          }
        })
        .on("error", async (err) => {
          console.error("Error comprimiendo video:", err);
          // Limpiar archivo temporal en caso de error
          try {
            await fs.unlink(tempInput);
          } catch (e) {}
          reject(err);
        })
        .save(outputPath);
    });
  }

  /**
   * Lista todos los videos disponibles
   */
  async listVideos() {
    try {
      const files = await fs.readdir(VIDEOS_DIR);
      const videos = [];

      for (const file of files) {
        if (file.startsWith("temp_")) continue; // Ignorar temporales

        const filePath = path.join(VIDEOS_DIR, file);
        const stats = await fs.stat(filePath);

        // Extraer nombre del proyecto del nombre del archivo
        const parts = file.split("_");
        const projectName = parts.slice(0, -1).join("_") || "general";

        videos.push({
          filename: file,
          path: filePath,
          projectName,
          size: stats.size,
          sizeFormatted: this.formatSize(stats.size),
          createdAt: stats.birthtime,
          modifiedAt: stats.mtime,
        });
      }

      // Ordenar por fecha de modificación (más recientes primero)
      videos.sort((a, b) => b.modifiedAt - a.modifiedAt);

      return videos;
    } catch (error) {
      console.error("Error listando videos:", error);
      return [];
    }
  }

  /**
   * Obtiene un video por nombre de archivo
   */
  async getVideo(filename) {
    const filePath = path.join(VIDEOS_DIR, filename);
    try {
      await fs.access(filePath);
      return {
        exists: true,
        path: filePath,
        filename,
      };
    } catch {
      return { exists: false };
    }
  }

  /**
   * Normaliza texto para búsqueda flexible
   * - Quita acentos
   * - Convierte a minúsculas
   * - Reemplaza guiones y espacios múltiples
   * - Normaliza errores ortográficos comunes
   */
  normalizeForSearch(text) {
    return text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Quitar acentos
      .replace(/[-_\s]+/g, ' ')        // Normalizar separadores a espacio
      .replace(/z/g, 's')              // avanze → avanse (y luego comparar)
      .replace(/c(?=[ei])/g, 's')      // avance → avanse
      .replace(/\s+/g, ' ')            // Múltiples espacios a uno
      .trim();
  }

  /**
   * Busca videos por nombre de proyecto (búsqueda flexible)
   * Tolera errores ortográficos, espacios vs guiones, acentos
   */
  async searchByProject(projectName) {
    const videos = await this.listVideos();
    const searchTermNorm = this.normalizeForSearch(projectName);
    const searchWords = searchTermNorm.split(' ').filter(w => w.length > 2);

    // Primero: búsqueda exacta normalizada
    let results = videos.filter((v) => {
      const projectNorm = this.normalizeForSearch(v.projectName);
      const filenameNorm = this.normalizeForSearch(v.filename);

      return projectNorm.includes(searchTermNorm) ||
             filenameNorm.includes(searchTermNorm);
    });

    // Si no hay resultados, buscar por palabras individuales
    if (results.length === 0 && searchWords.length > 0) {
      results = videos.filter((v) => {
        const projectNorm = this.normalizeForSearch(v.projectName);
        const filenameNorm = this.normalizeForSearch(v.filename);
        const combined = projectNorm + ' ' + filenameNorm;

        // Al menos una palabra debe coincidir
        return searchWords.some(word => combined.includes(word));
      });
    }

    // Si aún no hay resultados, búsqueda más flexible (cualquier palabra de 3+ chars)
    if (results.length === 0) {
      const originalWords = projectName.toLowerCase()
        .replace(/[-_]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length >= 3);

      results = videos.filter((v) => {
        const combined = (v.projectName + ' ' + v.filename).toLowerCase();
        return originalWords.some(word => combined.includes(word));
      });
    }

    return results;
  }

  /**
   * Elimina un video
   */
  async deleteVideo(filename) {
    const filePath = path.join(VIDEOS_DIR, filename);
    try {
      await fs.unlink(filePath);
      return { success: true, message: `Video ${filename} eliminado` };
    } catch (error) {
      return { success: false, message: error.message };
    }
  }

  /**
   * Elimina videos anteriores del mismo proyecto
   * @param {string} projectName - Nombre del proyecto (ya sanitizado)
   */
  async deleteOldProjectVideos(projectName) {
    try {
      const files = await fs.readdir(VIDEOS_DIR);

      for (const file of files) {
        if (file.startsWith("temp_")) continue;

        // Verificar si el archivo pertenece al mismo proyecto
        // Formato: projectname_timestamp.mp4
        if (file.startsWith(`${projectName}_`) && file.endsWith(".mp4")) {
          const filePath = path.join(VIDEOS_DIR, file);
          await fs.unlink(filePath);
          console.log(`Video anterior eliminado: ${file}`);
        }
      }
    } catch (error) {
      console.error("Error eliminando videos anteriores:", error);
    }
  }

  /**
   * Obtiene el estado de la cola de procesamiento
   */
  getQueueStatus() {
    return {
      isProcessing,
      queueLength: processingQueue.length,
      pendingJobs: processingQueue.map((j) => j.outputName),
    };
  }

  // Utilidades
  sanitizeFilename(name) {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]/gi, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .substring(0, 50);
  }

  formatSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    if (bytes < 1024 * 1024 * 1024)
      return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  }
}

module.exports = new VideoService();
