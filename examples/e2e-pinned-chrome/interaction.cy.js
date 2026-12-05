describe('pinned Chrome for Testing', () => {
  it('renders and handles a real loopback interaction', () => {
    expect(Cypress.browser.version).to.equal('158.0.8127.107');
    cy.visit('/');
    cy.window().then(async win => {
      const hints = await win.navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'fullVersionList']);
      expect(hints.architecture).to.equal('x86');
      expect(hints.bitness).to.equal('64');
      const brands = hints.fullVersionList.filter(entry => ['Chromium', 'Google Chrome'].includes(entry.brand));
      expect(brands.map(entry => entry.version)).to.include('158.0.8127.107');
    });
    cy.contains('button', 'Run check')
      .should(el => expect(el[0].getBoundingClientRect().width).to.equal(137))
      .click();
    cy.get('#status').should('have.text', 'Loopback interaction passed');
    cy.task('assertFinalChromeArgs').should('eq', true);
  });
});
