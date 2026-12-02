'use strict';

const React = require('react');

/** A tiny component rendered at build time and checked by the test. */
function Greeting(props) {
  return React.createElement('h1', { className: 'greeting' }, `Back from the dead, ${props.name}!`);
}

module.exports = { Greeting };
