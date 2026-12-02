'use strict';

const assert = require('assert');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { Greeting } = require('../src/greeting');

const html = renderToStaticMarkup(React.createElement(Greeting, { name: 'Ada' }));
assert.strictEqual(html, '<h1 class="greeting">Back from the dead, Ada!</h1>');
console.log('ok 1 - Greeting renders');
