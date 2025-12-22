import { useState, useEffect } from 'react';
import { Upload, Video, CheckCircle, XCircle, Trash2, Send, Loader2 } from 'lucide-react';
import * as api from '../services/api';

function VideosUpload() {
  const [uploading, setUploading] = useState(false);
  const [videos, setVideos] = useState([]);
  const [dragActive, setDragActive] = useState(false);
  const [uploadStatus, setUploadStatus] = useState(null);
  const [projectName, setProjectName] = useState('');
  const [queueStatus, setQueueStatus] = useState(null);
  const [sendModal, setSendModal] = useState({ open: false, video: null });
  const [sendPhone, setSendPhone] = useState('');
  const [sendCaption, setSendCaption] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    fetchVideos();
    // Actualizar estado de cola cada 5 segundos mientras hay procesamiento
    const interval = setInterval(fetchQueueStatus, 5000);
    return () => clearInterval(interval);
  }, []);

  const fetchVideos = async () => {
    try {
      const response = await api.getUploadedVideos();
      setVideos(response.videos || []);
    } catch (error) {
      console.error('Error fetching videos:', error);
    }
  };

  const fetchQueueStatus = async () => {
    try {
      const status = await api.getVideoQueueStatus();
      setQueueStatus(status);
    } catch (error) {
      console.error('Error fetching queue status:', error);
    }
  };

  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileInput = (e) => {
    if (e.target.files && e.target.files[0]) {
      handleFile(e.target.files[0]);
    }
  };

  const handleFile = async (file) => {
    const allowedExts = ['.mp4', '.mov', '.avi', '.webm', '.mkv', '.mpeg'];
    const ext = file.name.toLowerCase().substring(file.name.lastIndexOf('.'));

    if (!allowedExts.includes(ext)) {
      setUploadStatus({
        type: 'error',
        message: 'Formato no soportado. Usa: MP4, MOV, AVI, WEBM, MKV'
      });
      return;
    }

    if (!projectName.trim()) {
      setUploadStatus({
        type: 'error',
        message: 'Ingresa el nombre del proyecto/desarrollo antes de subir'
      });
      return;
    }

    setUploading(true);
    setUploadStatus({
      type: 'info',
      message: 'Subiendo y comprimiendo video... Esto puede tomar varios minutos.'
    });

    const formData = new FormData();
    formData.append('video', file);
    formData.append('projectName', projectName.trim());

    try {
      const response = await api.uploadVideo(formData);
      setUploadStatus({
        type: 'success',
        message: `Video comprimido exitosamente. Ahorro: ${response.savings}`
      });
      fetchVideos();
      setProjectName('');
    } catch (error) {
      console.error('Error:', error);
      setUploadStatus({
        type: 'error',
        message: error.response?.data?.error || error.message || 'Error al procesar video'
      });
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (filename) => {
    if (!confirm(`¿Eliminar el video ${filename}?`)) return;

    try {
      await api.deleteVideo(filename);
      setUploadStatus({
        type: 'success',
        message: `Video ${filename} eliminado`
      });
      fetchVideos();
    } catch (error) {
      setUploadStatus({
        type: 'error',
        message: 'Error al eliminar video'
      });
    }
  };

  const openSendModal = (video) => {
    setSendModal({ open: true, video });
    setSendCaption(`Video de avance: ${video.projectName.toUpperCase()}`);
  };

  const handleSendVideo = async () => {
    if (!sendPhone.trim()) {
      alert('Ingresa un numero de telefono');
      return;
    }

    setSending(true);
    try {
      await api.sendVideoToPhone(sendPhone, sendModal.video.filename, sendCaption);
      setUploadStatus({
        type: 'success',
        message: `Video enviado a ${sendPhone}`
      });
      setSendModal({ open: false, video: null });
      setSendPhone('');
      setSendCaption('');
    } catch (error) {
      setUploadStatus({
        type: 'error',
        message: error.message || 'Error al enviar video'
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="p-6 bg-white rounded-lg shadow">
      <h2 className="text-2xl font-bold mb-6 text-gray-800">Videos de Avance</h2>

      {/* Campo de nombre de proyecto */}
      <div className="mb-4">
        <label className="block text-sm font-medium text-gray-700 mb-2">
          Nombre del Proyecto/Desarrollo *
        </label>
        <input
          type="text"
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
          placeholder="Ej: ESTEPA, PB-CIM, AURORA"
          className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-navetec-primary focus:border-transparent"
          disabled={uploading}
        />
        <p className="text-xs text-gray-500 mt-1">
          El bot buscara videos por este nombre cuando el cliente pida adelantos
        </p>
      </div>

      {/* Zona de arrastrar y soltar */}
      <div
        className={`border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
          dragActive ? 'border-navetec-primary bg-blue-50' : 'border-gray-300'
        } ${uploading ? 'opacity-50 cursor-not-allowed' : ''}`}
        onDragEnter={handleDrag}
        onDragLeave={handleDrag}
        onDragOver={handleDrag}
        onDrop={handleDrop}
      >
        <Video className="mx-auto h-12 w-12 text-gray-400 mb-4" />

        <p className="text-lg mb-2">
          Arrastra y suelta tu video aqui
        </p>
        <p className="text-sm text-gray-500 mb-4">
          o
        </p>

        <label className="inline-block">
          <input
            type="file"
            accept=".mp4,.mov,.avi,.webm,.mkv,.mpeg"
            onChange={handleFileInput}
            className="hidden"
            disabled={uploading}
          />
          <span className="px-4 py-2 bg-navetec-primary text-white rounded hover:bg-navetec-dark cursor-pointer inline-block">
            Seleccionar video
          </span>
        </label>

        <p className="text-xs text-gray-500 mt-4">
          Formatos: MP4, MOV, AVI, WEBM, MKV. Max 500MB. El video se comprimira automaticamente.
        </p>
      </div>

      {/* Estado de subida */}
      {uploadStatus && (
        <div className={`mt-4 p-4 rounded ${
          uploadStatus.type === 'success' ? 'bg-green-100 text-green-700' :
          uploadStatus.type === 'info' ? 'bg-blue-100 text-blue-700' :
          'bg-red-100 text-red-700'
        }`}>
          <div className="flex items-center">
            {uploadStatus.type === 'success' && <CheckCircle className="h-5 w-5 mr-2" />}
            {uploadStatus.type === 'error' && <XCircle className="h-5 w-5 mr-2" />}
            {uploadStatus.type === 'info' && <Loader2 className="h-5 w-5 mr-2 animate-spin" />}
            <span>{uploadStatus.message}</span>
          </div>
        </div>
      )}

      {uploading && (
        <div className="mt-4 flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-navetec-primary"></div>
          <span className="ml-2">Procesando video (puede tomar varios minutos)...</span>
        </div>
      )}

      {/* Estado de la cola */}
      {queueStatus && queueStatus.isProcessing && (
        <div className="mt-4 p-3 bg-yellow-50 rounded border border-yellow-200">
          <p className="text-sm text-yellow-800">
            <Loader2 className="h-4 w-4 inline mr-2 animate-spin" />
            Procesando video... {queueStatus.queueLength} en cola
          </p>
        </div>
      )}

      {/* Lista de videos */}
      <div className="mt-8">
        <h3 className="text-lg font-semibold mb-4">Videos Disponibles ({videos.length})</h3>

        {videos.length === 0 ? (
          <p className="text-gray-500">No hay videos cargados</p>
        ) : (
          <div className="space-y-3">
            {videos.map((video) => (
              <div
                key={video.filename}
                className="p-4 bg-gray-50 rounded-lg border border-gray-200 flex items-center justify-between"
              >
                <div className="flex items-center flex-1 min-w-0">
                  <Video className="h-8 w-8 text-purple-600 mr-3 flex-shrink-0" />
                  <div className="min-w-0">
                    <p className="font-medium truncate">{video.projectName || 'Sin proyecto'}</p>
                    <p className="text-sm text-gray-500">
                      {video.sizeFormatted} - {new Date(video.modifiedAt).toLocaleDateString()}
                    </p>
                    <p className="text-xs text-gray-400 truncate">{video.filename}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 ml-4">
                  <button
                    onClick={() => openSendModal(video)}
                    className="p-2 text-blue-600 hover:bg-blue-100 rounded"
                    title="Enviar por WhatsApp"
                  >
                    <Send className="h-5 w-5" />
                  </button>
                  <button
                    onClick={() => handleDelete(video.filename)}
                    className="p-2 text-red-500 hover:bg-red-100 rounded"
                    title="Eliminar"
                  >
                    <Trash2 className="h-5 w-5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Info */}
      <div className="mt-6 p-4 bg-blue-50 rounded border border-blue-200">
        <p className="text-sm text-blue-800">
          <strong>Como funciona:</strong> Cuando un cliente pida "video de avance" o "adelanto" de un proyecto,
          el bot buscara automaticamente videos que coincidan con el nombre del desarrollo y los enviara.
        </p>
      </div>

      {/* Modal de envio */}
      {sendModal.open && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 w-full max-w-md mx-4">
            <h3 className="text-lg font-semibold mb-4">Enviar Video</h3>

            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Telefono (con codigo de pais)
              </label>
              <input
                type="text"
                value={sendPhone}
                onChange={(e) => setSendPhone(e.target.value)}
                placeholder="Ej: 5212345678901"
                className="w-full px-4 py-2 border border-gray-300 rounded-lg"
              />
            </div>

            <div className="mb-4">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Mensaje (opcional)
              </label>
              <textarea
                value={sendCaption}
                onChange={(e) => setSendCaption(e.target.value)}
                rows={2}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-3">
              <button
                onClick={() => setSendModal({ open: false, video: null })}
                className="px-4 py-2 border border-gray-300 rounded hover:bg-gray-100"
                disabled={sending}
              >
                Cancelar
              </button>
              <button
                onClick={handleSendVideo}
                disabled={sending}
                className="px-4 py-2 bg-navetec-primary text-white rounded hover:bg-navetec-dark disabled:opacity-50"
              >
                {sending ? 'Enviando...' : 'Enviar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default VideosUpload;
