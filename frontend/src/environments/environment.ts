export const environment = {
  production: false,
  authApiUrl: '', // In development, relative paths route through proxy.conf.json
  nodeApiUrl: '',
  adminPortalUrl: 'http://localhost:4300',
  googleMapsApiKey: '', // Resolved dynamically from backend /api/legal/maps/config when GOOGLE_MAPS_ENABLED=true
  firebase: {
    apiKey: "AIzaSyAbT7gkJLThxS6OwKp7X98E5ehfpQnBRPY",
    authDomain: "legalconnect-501109.web.app",
    projectId: "legalconnect-501109",
    storageBucket: "legalconnect-501109.firebasestorage.app",
    messagingSenderId: "14034347861",
    appId: "1:14034347861:web:da3b88cf868cb0162cf1dc",
    measurementId: "G-DX0T54MBHC"
  }
};