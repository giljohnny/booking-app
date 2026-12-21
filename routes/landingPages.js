'use strict';

const fs = require('node:fs');
const path = require('node:path');
const origin = 'https://www.gtrec.de';
const pages = {
  services: {
    en: ['/employers/', 'Hire SAP consultants and SaaS Account Executives', 'Discuss your hiring needs, recruitment model and search for SAP or software sales talent in DACH.'],
    de: ['/de/unternehmen/', 'Personal für SAP und Softwarevertrieb finden', 'Besetzen Sie SAP- und Vertriebspositionen in der DACH-Region. Informieren Sie sich über die Suche und die Zusammenarbeit mit GTREC.'],
  },
  roles: {
    en: ['/roles/', 'Remote roles in Germany', 'Explore SAP consulting and software sales opportunities for people based in Germany. Contact GTREC about a role.'],
    de: ['/de/jobs/', 'Remote-Jobs in Deutschland', 'Entdecken Sie Stellen in der SAP-Beratung und im Softwarevertrieb für Bewerber mit Wohnsitz in Deutschland.'],
  },
  contact: {
    en: ['/contact/', 'Contact GTREC', 'Send a hiring brief or career enquiry to GTREC by form, email or phone.'],
    de: ['/de/kontakt/', 'Kontakt zu GTREC', 'Kontaktieren Sie GTREC per Formular, E-Mail oder Telefon zu Ihrer Personalsuche oder Bewerbung.'],
  },
  projects: {
    en: ['/projects/', 'Independent side projects', 'Explore two AI-assisted experiments by GTREC, a booking prototype and a timing game.'],
  },
};

// Reuse the homepage content so role changes and contact forms stay in sync.
module.exports = function registerPages(app) {
  for (const lang of ['en', 'de']) {
    const home = lang === 'de' ? '/de/' : '/';
    const html = fs.readFileSync(path.join(__dirname, '../public-landing', home, 'index.html'), 'utf8');
    for (const [id, translations] of Object.entries(pages)) {
      if (!translations[lang]) continue;
      const [url, title, description] = translations[lang];
      const other = translations[lang === 'de' ? 'en' : 'de'];
      const start = html.indexOf('<section id="' + id + '"');
      if (start < 0) throw new Error('Missing landing section ' + id);
      const section = html.slice(start, html.indexOf('</section>', start) + 10);
      let body = id === 'services' ? '<h1>' + title + '</h1>' + section :
        section.replace('<h2>', '<h1>').replace('</h2>', '</h1>');
      if (id === 'contact') body += html.slice(html.indexOf('<details id="privacy"'), html.indexOf('</details>') + 10);
      const alternates = Object.entries(translations).map(([code, [route]]) =>
        '<link rel="alternate" hreflang="' + code + '" href="' + origin + route + '">').join('\n');
      const page = html
        .replace(/<section class="hero">[\s\S]*?<footer>/, () => body + '\n<footer>')
        .replace('<main id="top"', '<main data-page="' + id + '" id="top"')
        .replace(/<title>.*?<\/title>/, '<title>' + title + ' | GTREC</title>')
        .replace(/<link rel="alternate".*\n/g, '')
        .replace(/<link rel="canonical".*>/m, alternates + '\n<link rel="canonical" href="' + origin + url + '">')
        .replace(/(<meta (?:name="description"|property="og:description") content=")[^"]+/, '$1' + description)
        .replace(/(<meta property="og:description" content=")[^"]+/, '$1' + description)
        .replace(/(<meta property="og:title" content=")[^"]+/, '$1' + title + ' | GTREC')
        .replace(/(<meta property="og:url" content=")[^"]+/, '$1' + origin + url)
        .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')
        .replace(/<a href="[^"]+" hreflang=/, other ? '<a href="' + other[0] + '" hreflang=' : '$&')
        .replace('href="' + url + '"', 'aria-current="page" href="' + url + '"');
      app.get(url, (req, res) => res.send(page));
    }
  }
};
