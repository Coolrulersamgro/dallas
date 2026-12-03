module.exports = ({ config }) => ({
  ...config,
  experiments: {
    ...(config.experiments || {}),
    // Vercel serves Dallas at the domain root; GitHub Pages sets this to /dallas.
    baseUrl: process.env.EXPO_PUBLIC_BASE_URL || '/',
  },
});
