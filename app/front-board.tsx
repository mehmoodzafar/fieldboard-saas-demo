/** A still picture of the board for the front page, made from the same styles. Not live data. */
const PEOPLE = ['Dana Whitlock', 'Owen Castillo', 'Ruth Ferreira']
const CARDS = [
  { lane: 0, top: 24, height: 88, state: 'done', time: '8:00 AM', title: 'Furnace will not light', who: 'Joan Petrakis' },
  { lane: 0, top: 168, height: 60, state: 'in_progress', time: '10:30 AM', title: 'Oven hood fan rattles', who: 'Alder Street Bakery' },
  { lane: 0, top: 312, height: 140, state: 'open', time: '1:00 PM', title: 'Annual boiler service', who: 'Lakeview Apartments' },
  { lane: 1, top: 82, height: 116, state: 'in_progress', time: '9:00 AM', title: 'Water heater leak', who: 'Tomas Reyes', urgent: true },
  { lane: 1, top: 370, height: 84, state: 'open', time: '2:00 PM', title: 'Radiator balancing', who: 'Nadia Ostrowski' },
  { lane: 2, top: 110, height: 52, state: 'done', time: '9:30 AM', title: 'Carbon monoxide check', who: 'Joan Petrakis' },
  { lane: 2, top: 254, height: 116, state: 'open', time: '12:00 PM', title: 'Walk-in cooler not holding', who: 'Alder Street Bakery' },
]

export function FrontBoard() {
  return (
    <div className="picture" aria-hidden="true">
      <div className="wall">
        <div className="heads">
          <span />
          {PEOPLE.map((name) => (
            <h2 key={name}>{name}</h2>
          ))}
        </div>
        <div className="lanes" style={{ height: 500, '--half': '28.8px', '--offset': '24px' } as React.CSSProperties}>
          <div className="hours">
            {['8 AM', '9 AM', '10 AM', '11 AM', '12 PM', '1 PM', '2 PM', '3 PM'].map((label, i) => (
              <span key={label} style={{ top: 24 + i * 57.6 }}>
                {label}
              </span>
            ))}
          </div>
          {PEOPLE.map((name, lane) => (
            <div key={name} className="lane">
              {CARDS.filter((c) => c.lane === lane).map((c) => (
                <div key={c.title} className={`card ${c.state}${c.height < 70 ? ' short' : ''}`} style={{ top: c.top, height: c.height }}>
                  <span className="card-top">
                    <b>{c.time}</b>
                    {c.urgent && <strong>Urgent</strong>}
                  </span>
                  <span className="card-title">{c.title}</span>
                  <span className="card-who">{c.who}</span>
                </div>
              ))}
            </div>
          ))}
          <div className="now" style={{ top: 190 }} />
        </div>
      </div>
    </div>
  )
}
