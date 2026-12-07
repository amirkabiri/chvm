// Keep Node's automatic proxy layer out of fixture subprocesses. chvm's
// explicit proxy settings and the loopback proxy tests still use their own env.
process.env.NODE_USE_ENV_PROXY = '0';
