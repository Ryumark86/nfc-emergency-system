(function (global) {
  var PLATFORMS = {
    x: { base: 'https://x.com/' },
    instagram: { base: 'https://instagram.com/' },
    facebook: { base: 'https://facebook.com/' }
  };

  function isHttpUrl(value) {
    try {
      var url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (error) {
      return false;
    }
  }

  function normalizeSocial(kind, raw) {
    var platform = PLATFORMS[kind];
    if (!platform) return '';
    var value = String(raw == null ? '' : raw).trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) {
      return isHttpUrl(value) ? value : '';
    }
    var handle = value.replace(/^@+/, '').trim();
    if (!handle) return '';
    if (!/^[A-Za-z0-9._\-\/]+$/.test(handle)) return '';
    return platform.base + handle.split('/').map(encodeURIComponent).join('/');
  }

  function safeSocialHref(value) {
    var trimmed = String(value == null ? '' : value).trim();
    return isHttpUrl(trimmed) ? trimmed : '';
  }

  function socialFor(contact, kind) {
    if (!contact || !contact.social) return '';
    return safeSocialHref(contact.social[kind]);
  }

  global.SocialLinks = {
    normalizeSocial: normalizeSocial,
    safeSocialHref: safeSocialHref,
    socialFor: socialFor,
    platforms: PLATFORMS
  };
})(window);
