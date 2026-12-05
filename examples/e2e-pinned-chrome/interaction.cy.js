describe('pinned Chrome for Testing', () => {
  it('renders and handles a real loopback interaction', () => {
    const version = Cypress.expose('expectedVersion');
    expect(Cypress.browser.version).to.equal(version);
    cy.visit('/');
    cy.window().then(async win => {
      const hints = await win.navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'fullVersionList']);
      expect(hints.architecture).to.equal('x86');
      expect(hints.bitness).to.equal('64');
      const brands = hints.fullVersionList.filter(entry => ['Chromium', 'Google Chrome'].includes(entry.brand));
      expect(brands.map(entry => entry.version)).to.include(version);
    });
    cy.contains('button', 'Run check')
      .should(el => expect(el[0].getBoundingClientRect().width).to.equal(137))
      .click();
    cy.get('#status').should('have.text', 'Loopback interaction passed');
    cy.window().its('canvasObservation').should('deep.equal', {
      mode: Cypress.expose('expectedCanvasMode'), pixel: [32, 160, 96, 255],
    });
    cy.task('assertFinalChromeArgs').should('eq', true);
  });
});
