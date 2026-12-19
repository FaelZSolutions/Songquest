'use strict';

/** A search that found nothing usable, as opposed to a service being broken. */
class NotFound extends Error {}

module.exports = { NotFound };
