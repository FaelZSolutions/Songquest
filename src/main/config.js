'use strict';

/**
 * Songquest's own Twitch application, so users only have to press "Log in" and "Authorize".
 * A Client ID is public, not a secret. It must belong to an app whose Client Type is "Public".
 * While this is empty, Settings asks each user for their own.
 */
const TWITCH_CLIENT_ID = 'rxkkme2thprpuyb50oovsrn1o2kko7';

module.exports = { TWITCH_CLIENT_ID };
