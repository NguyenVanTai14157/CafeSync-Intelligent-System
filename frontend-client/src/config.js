const API_URL = import.meta.env.VITE_API_URL || (['localhost', '127.0.0.1'].includes(window.location.hostname)
  ? 'http://localhost:5100' 
  : 'https://cafesync-intelligent-system-sntf.onrender.com');

export default API_URL;
