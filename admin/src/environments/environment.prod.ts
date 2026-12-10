export const environment = {
  production: true,
  demoMode: false,
  smartLoadingThresholdMs: 150,
  apiUrl: 'https://legalconnect-auth.onrender.com/api/admin',
  nodeUrl: 'https://legalconnect-legal.onrender.com/api/legal',
  userAppUrl: 'https://legalconnect-frontend.onrender.com',
  googleMapsApiKey: '' // Resolved dynamically from backend /api/legal/maps/config when GOOGLE_MAPS_ENABLED=true
};