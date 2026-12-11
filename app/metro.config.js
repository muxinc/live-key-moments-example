const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const sharedRoot = path.resolve(__dirname, '../shared');

const config = getDefaultConfig(__dirname);

config.watchFolders = [...new Set([...(config.watchFolders ?? []), sharedRoot])];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')];

module.exports = config;
