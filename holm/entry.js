const pair = /^#pair=\d{6}$/.test(location.hash) ? location.hash : '';
location.replace('/start' + pair);
