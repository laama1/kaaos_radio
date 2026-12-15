const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

// Loads the event renderer with a minimal fake list, template, and API.
function fixture(fetchImplementation, browserTimeZone = 'America/Los_Angeles') {
    const errors = [];
    const dateTimeOptions = [];
    // Creates a container that records rendered nodes and accessibility attributes.
    function createContainer() {
        return {
            children: [],
            attributes: {},
            inert: false,
            // Stores nodes rendered into the container.
            replaceChildren(...children) {
                this.children = children;
            },
            // Stores attributes updated by the events renderer.
            setAttribute(name, value) {
                this.attributes[name] = value;
            }
        };
    }
    const list = createContainer();
    const primaryContainer = createContainer();
    const extraContainer = createContainer();
    const extraContent = createContainer();
    const toggleButton = {
        attributes: { 'aria-expanded': 'false' },
        hidden: false,
        listeners: {},
        // Registers the expansion control's click listener.
        addEventListener(name, listener) {
            this.listeners[name] = listener;
        },
        // Reads the current accessible button state.
        getAttribute(name) {
            return this.attributes[name];
        },
        // Stores accessible state updated by the renderer.
        setAttribute(name, value) {
            this.attributes[name] = value;
        },
        // Simulates a user activating the expansion control.
        click() {
            this.listeners.click();
        }
    };
    const template = {
        content: {
            firstElementChild: {
                // Creates a fresh event card with the expected data fields.
                cloneNode() {
                    const fields = new Map();
                    for (const selector of [
                        '[data-event-title]',
                        '[data-event-date]',
                        '[data-event-genre]'
                    ]) {
                        fields.set(selector, { textContent: '', dateTime: '' });
                    }
                    return {
                        fields,
                        // Returns the requested event card field.
                        querySelector(selector) {
                            return fields.get(selector);
                        }
                    };
                }
            }
        }
    };
    // Mimics the browser timezone and delegates formatting to the platform formatter.
    function BrowserDateTimeFormat(locale, options) {
        if (!options) {
            return {
                // Reports the timezone configured for this test's browser.
                resolvedOptions() {
                    return { timeZone: browserTimeZone };
                }
            };
        }
        dateTimeOptions.push(options);
        return new Intl.DateTimeFormat(locale, options);
    }
    const context = vm.createContext({
        Intl: { DateTimeFormat: BrowserDateTimeFormat },
        document: {
            // Exposes the fake event list and card template.
            getElementById(id) {
                const elements = {
                    upcomingEventsList: list,
                    upcomingEventsPrimary: primaryContainer,
                    upcomingEventsExtra: extraContainer,
                    upcomingEventsExtraContent: extraContent,
                    upcomingEventsToggle: toggleButton
                };
                if (elements[id]) {
                    return elements[id];
                }
                return template;
            },
            // Creates the status paragraph used for loading and error messages.
            createElement(tagName) {
                assert.equal(tagName, 'p');
                return { className: '', textContent: '' };
            }
        },
        fetch: fetchImplementation,
        console: {
            // Captures API errors for assertions.
            error(...args) {
                errors.push(args);
            }
        }
    });
    vm.runInContext(
        `${readFileSync(require.resolve('../scripts/get_seuraavat.js'), 'utf8')}\n` +
            'this.EventList = get_seuraavat;',
        context
    );
    return {
        dateTimeOptions,
        errors,
        list,
        primaryContainer,
        extraContainer,
        extraContent,
        toggleButton,
        EventList: context.EventList
    };
}

// Verifies upcoming events are sorted, formatted, and rendered as text safely.
test('fetches and renders the next events with start time, title, and genre', async function renderEvents() {
    const now = Math.floor(Date.now() / 1000);
    const earlierStart = now + 3600;
    const laterStart = now + 7200;
    const requests = [];
    // Supplies representative data from the upcoming-events API.
    async function fetchEvents(url) {
        requests.push(url);
        return {
            ok: true,
            // Returns events in reverse order and includes a past event.
            async json() {
                return {
                    status: 'ok',
                    events: [
                        { title: 'Later', startdate: laterStart, genre: 'Trance' },
                        { title: 'Past', startdate: now - 60, genre: 'Old' },
                        { title: 'Retropenun Ysärit', startdate: earlierStart, genre: '90&#039;s, dance' }
                    ]
                };
            }
        };
    }

    const browserTimeZone = 'America/Los_Angeles';
    const {
        dateTimeOptions,
        EventList,
        list,
        primaryContainer,
        extraContainer,
        extraContent,
        toggleButton
    } = fixture(fetchEvents, browserTimeZone);
    await new EventList().load();

    assert.deepEqual(requests, ['https://kaaosradio.fi/nytsoi_api/get_seuraavat.php']);
    assert.equal(dateTimeOptions[0].timeZone, browserTimeZone);
    assert.equal(primaryContainer.children.length, 1);
    assert.equal(extraContent.children.length, 1);
    assert.equal(toggleButton.hidden, false);
    assert.equal(list.attributes['data-expanded'], 'false');
    assert.equal(extraContainer.attributes['aria-hidden'], 'true');
    assert.equal(extraContainer.inert, true);
    assert.equal(primaryContainer.children[0].fields.get('[data-event-title]').textContent, 'Retropenun Ysärit');
    assert.equal(primaryContainer.children[0].fields.get('[data-event-genre]').textContent, "90's, dance");
    assert.equal(
        primaryContainer.children[0].fields.get('[data-event-date]').dateTime,
        new Date(earlierStart * 1000).toISOString()
    );
    assert.equal(
        primaryContainer.children[0].fields.get('[data-event-date]').textContent,
        new Intl.DateTimeFormat('fi-FI', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: browserTimeZone
        }).format(new Date(earlierStart * 1000))
    );
    assert.equal(extraContent.children[0].fields.get('[data-event-title]').textContent, 'Later');
    toggleButton.click();
    assert.equal(list.attributes['data-expanded'], 'true');
    assert.equal(toggleButton.attributes['aria-expanded'], 'true');
    assert.equal(toggleButton.attributes['aria-label'], 'Show fewer upcoming events');
    assert.equal(extraContainer.attributes['aria-hidden'], 'false');
    assert.equal(extraContainer.inert, false);
    toggleButton.click();
    assert.equal(list.attributes['data-expanded'], 'false');
});

// Verifies an empty API response replaces the loading state with an empty state.
test('shows an empty state when the API returns no upcoming events', async function renderEmptyState() {
    // Returns a valid response with no scheduled events.
    async function fetchEmptyEvents() {
        return { ok: true, async json() { return { status: 'ok', events: [] }; } };
    }

    const { EventList, primaryContainer, toggleButton } = fixture(fetchEmptyEvents);
    await new EventList().load();

    assert.equal(primaryContainer.children.length, 1);
    assert.equal(primaryContainer.children[0].textContent, 'No upcoming events announced yet.');
    assert.equal(toggleButton.hidden, true);
});

// Verifies network failures are surfaced to the user and logged.
test('shows an error state and logs failed requests', async function renderErrorState() {
    // Simulates a failed request without accessing the network.
    async function fetchFailure() {
        throw new Error('network unavailable');
    }

    const { errors, EventList, primaryContainer } = fixture(fetchFailure);
    await new EventList().load();

    assert.equal(primaryContainer.children.length, 1);
    assert.equal(primaryContainer.children[0].textContent, 'Upcoming events could not be loaded.');
    assert.equal(errors.length, 1);
});
