class get_seuraavat {
    // Finds the events list and reusable event card template.
    constructor() {
        this.container = document.getElementById('upcomingEventsList');
        this.primaryContainer = document.getElementById('upcomingEventsPrimary');
        this.extraContainer = document.getElementById('upcomingEventsExtra');
        this.extraContent = document.getElementById('upcomingEventsExtraContent');
        this.toggleButton = document.getElementById('upcomingEventsToggle');
        this.template = document.getElementById('upcomingEventTemplate');
        if (
            !this.container ||
            !this.primaryContainer ||
            !this.extraContainer ||
            !this.extraContent ||
            !this.toggleButton ||
            !this.template?.content?.firstElementChild
        ) {
            throw new Error('Upcoming events list, toggle, or template is missing');
        }
        this.toggleButton.addEventListener('click', this.toggleExpanded.bind(this));
        this.toggleButton.hidden = true;
        this.setExpanded(false);
        const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        this.dateFormatter = new Intl.DateTimeFormat('fi-FI', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: browserTimeZone
        });
    }

    // Fetches the API response and updates the panel, reporting network or data errors.
    async load() {
        this.renderMessage('Loading upcoming events...');
        try {
            const response = await fetch('https://kaaosradio.fi/nytsoi_api/get_seuraavat.php');
            if (!response.ok) {
                throw new Error(`Upcoming events request failed: HTTP ${response.status}`);
            }

            const data = await response.json();
            if (data?.status !== 'ok' || !Array.isArray(data.events)) {
                throw new TypeError('Upcoming events response has an invalid format');
            }

            this.render(data.events);
        } catch (error) {
            this.renderMessage('Upcoming events could not be loaded.');
            console.error('Unable to load upcoming events:', error);
        }
    }

    // Sorts and renders future events using text nodes rather than interpreting API text as HTML.
    render(events) {
        const upcomingEvents = [];
        for (const event of events) {
            const startTimestamp = Number(event?.startdate);
            if (
                typeof event?.title === 'string' &&
                Number.isFinite(startTimestamp) &&
                startTimestamp * 1000 >= Date.now()
            ) {
                upcomingEvents.push({ ...event, startTimestamp });
            }
        }

        // Keeps the soonest event at the top even if the API order changes.
        upcomingEvents.sort((first, second) => first.startTimestamp - second.startTimestamp);
        if (upcomingEvents.length === 0) {
            this.renderMessage('No upcoming events announced yet.');
            return;
        }

        this.toggleButton.hidden = upcomingEvents.length <= 1;
        this.setExpanded(false);
        const cards = [];
        for (const event of upcomingEvents) {
            const card = this.template.content.firstElementChild.cloneNode(true);
            const startTime = new Date(event.startTimestamp * 1000);
            const dateElement = card.querySelector('[data-event-date]');

            card.querySelector('[data-event-title]').textContent = this.decodeEntities(event.title);
            dateElement.dateTime = startTime.toISOString();
            dateElement.textContent = this.dateFormatter.format(startTime);
            card.querySelector('[data-event-genre]').textContent = event.genre
                ? this.decodeEntities(String(event.genre))
                : 'Genre not specified';
            cards.push(card);
        }
        this.primaryContainer.replaceChildren(cards[0]);
        this.extraContent.replaceChildren(...cards.slice(1));
    }

    // Updates the list and button accessibility state to match the expanded view.
    setExpanded(expanded) {
        this.container.setAttribute('data-expanded', String(expanded));
        this.toggleButton.setAttribute('aria-expanded', String(expanded));
        this.extraContainer.setAttribute('aria-hidden', String(!expanded));
        this.extraContainer.inert = !expanded;
        this.toggleButton.setAttribute(
            'aria-label',
            expanded ? 'Show fewer upcoming events' : 'Show all upcoming events'
        );
    }

    // Toggles between showing only the first event and showing the complete list.
    toggleExpanded() {
        this.setExpanded(this.toggleButton.getAttribute('aria-expanded') !== 'true');
    }

    // Displays a loading, empty, or error message in the event list.
    renderMessage(message) {
        const status = document.createElement('p');
        status.className = 'upcoming-events-empty';
        status.textContent = message;
        this.toggleButton.hidden = true;
        this.setExpanded(false);
        this.primaryContainer.replaceChildren(status);
        this.extraContent.replaceChildren();
    }

    // Decodes common HTML entities from API strings before assigning them as text.
    decodeEntities(value) {
        return value
            .replace(/&amp;/gi, '&')
            .replace(/&quot;/gi, '"')
            .replace(/&#0*39;|&#x0*27;/gi, "'")
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>');
    }
}
