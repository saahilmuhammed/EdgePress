// Workers stop the clock while code runs. PHP's uniqid() waits for the time to change,
// so without this it loops until Cloudflare resets the object (Plugins and Themes did).
const realNow = Date.now.bind(Date);
let last = 0;
Date.now = () => (last = Math.max(realNow(), last + 0.01));
