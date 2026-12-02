'use strict';

const fs = require('fs');
const path = require('path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Greeting } = require('../src/greeting');

const html = `<!doctype html>\n${renderToStaticMarkup(React.createElement(Greeting, { name: 'repository' }))}\n`;
fs.mkdirSync(path.join(__dirname, '..', 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'dist', 'index.html'), html);
console.log('built dist/index.html');
